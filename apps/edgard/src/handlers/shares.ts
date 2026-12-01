import { authorize, type Scope } from '@edgar/access';
import { err, ok, problem, type Environment, type Problem, type Result } from '@edgar/core';
import { read, transaction, type Database } from '@edgar/database';
import { recordAudit } from '@edgar/engine';
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { secretsOf } from '../cards/ports';
import { errors } from '../error';

/** The shortest secret a shared text is checked for; a shorter value, such as `on`, would refuse ordinary text. */
const shortestSecret = 8;

/** The longest text a link shares. */
const longestText = 400_000;

/**
 * Hashes a link's token: only the hash is stored, so a copy of the database opens no link.
 * @param token The token in the link.
 * @returns The SHA-256 of the token, in hex.
 */
function hashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Names the member a scope acts for, or null for the local socket.
 * @param scope Who asks.
 * @returns The member id, or null.
 */
function actorOf(scope: Scope) {
  return scope.principal.kind === 'member' ? scope.principal.member : null;
}

/** A shared text as its public page shows it. */
export interface SharedText {
  readonly title: string | null;
  readonly text: string;
  readonly createdAt: Date;
}

/** What the share ports need: the database, the address links start with, and the workspace's secret values. */
export interface ShareDependencies {
  readonly database: Database;
  readonly publicAddress: string | undefined;
  readonly secrets: readonly string[];
}

/**
 * Lists the secret values a shared text must not hold: the set credential variables of the workspace, the variables the configuration declares, and EDGAR_SECRET_KEY, each of at least eight characters.
 * @param environment The workspace's variables.
 * @param declared The variable names the configuration and the mounts declare.
 * @returns The values, never logged.
 */
export function shareSecrets(
  environment: Environment,
  declared: readonly string[],
): readonly string[] {
  const named = [...declared, 'EDGAR_SECRET_KEY'].flatMap((name) => environment[name] ?? []);
  const values = new Set([...secretsOf(environment), ...named]);
  return [...values].filter((value) => value.length >= shortestSecret);
}

/**
 * Tells whether a text holds one of the secrets.
 * @param text The text.
 * @param secrets The secret values.
 * @returns True when any secret appears in it.
 */
function holdsSecret(text: string, secrets: readonly string[]): boolean {
  return secrets.some((secret) => text.includes(secret));
}

/**
 * Reads a text's title: its first line that is a `# ` heading.
 * @param text The text.
 * @returns The title, at most 300 characters, or null when no line is one.
 */
export function titleOf(text: string): string | null {
  const line = text.split('\n').find((entry) => entry.startsWith('# '));
  const title = line?.slice(2).trim().slice(0, 300) ?? '';
  return title === '' ? null : title;
}

/** Publishes a text at a public link for a mount. */
export type Share = (
  mountId: string,
  scope: Scope,
  text: string,
) => Promise<Result<{ readonly token: string; readonly url: string }, Problem>>;

/**
 * Builds the share of a text: an Operator or Admin only, refused when the text holds a workspace secret, else kept under the hash of a random token whose link anyone may open, and written to the audit log.
 * @param dependencies The database, the public address and the secrets.
 * @returns The share.
 */
export function createShare(dependencies: ShareDependencies): Share {
  const { database, secrets } = dependencies;
  return async (mountId, scope, text) => {
    const allowed = authorize(scope, 'run.retry', undefined);
    if (!allowed.ok) return allowed;
    if (text.length === 0 || text.length > longestText)
      return err(problem(errors, 'error_share_invalid', { length: text.length }));
    if (holdsSecret(text, secrets)) return err(problem(errors, 'error_share_secret'));
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
    const tokenHash = hashOf(token);
    const actor = actorOf(scope);
    const kept = await transaction(database, async (open) => {
      await open
        .insertInto('shares')
        .values({
          token_hash: tokenHash,
          mount_id: mountId,
          title: titleOf(text),
          text,
          created_by: actor,
        })
        .execute();
      await recordAudit(open, {
        actor,
        action: 'share.created',
        target: mountId,
        detail: { link: tokenHash.slice(0, 12) },
      });
      return ok(undefined);
    });
    if (!kept.ok) return kept;
    return ok({ token, url: `${dependencies.publicAddress ?? ''}/pub/x/${token}` });
  };
}

/** Stops a public link a mount made, for the person who asked. */
export type Unshare = (
  mountId: string,
  scope: Scope,
  token: string,
) => Promise<Result<undefined, Problem>>;

/**
 * Builds the stop of a public link: the mount's own link is marked stopped and written to the audit log the first time; stopping it again changes nothing; a token of another mount, or none, is error_share_unknown.
 * @param dependencies The database.
 * @returns The stop.
 */
export function createUnshare(dependencies: Pick<ShareDependencies, 'database'>): Unshare {
  const { database } = dependencies;
  return async (mountId, scope, token) =>
    transaction(database, async (open) => {
      const tokenHash = hashOf(token);
      const link = await open
        .selectFrom('shares')
        .select('revoked_at')
        .where('token_hash', '=', tokenHash)
        .where('mount_id', '=', mountId)
        .forUpdate()
        .executeTakeFirst();
      if (link === undefined)
        return err(problem(errors, 'error_share_unknown', { mount: mountId }));
      if (link.revoked_at !== null) return ok(undefined);
      await open
        .updateTable('shares')
        .set({ revoked_at: sql<Date>`now()` })
        .where('token_hash', '=', tokenHash)
        .execute();
      await recordAudit(open, {
        actor: actorOf(scope),
        action: 'share.revoked',
        target: mountId,
        detail: { link: tokenHash.slice(0, 12) },
      });
      return ok(undefined);
    });
}

/** Finds a shared text by its token, or undefined when its page answers not found. */
export type FindShare = (token: string) => Promise<Result<SharedText | undefined, Problem>>;

/**
 * Builds the read behind a public page: a link not stopped, of a mount the workspace still loads, whose text holds no workspace secret now, since the secrets may have changed since it was shared.
 * @param dependencies The database, the secrets and the ids of the mounts loaded now.
 * @returns The read.
 */
export function createFindShare(
  dependencies: Pick<ShareDependencies, 'database' | 'secrets'> & {
    readonly mounts: ReadonlySet<string>;
  },
): FindShare {
  const { database, secrets, mounts } = dependencies;
  return async (token) => {
    if (!/^[0-9a-f]{32}$/.test(token)) return ok(undefined);
    const row = await read(database, (reader) =>
      reader
        .selectFrom('shares')
        .select(['mount_id', 'title', 'text', 'created_at'])
        .where('token_hash', '=', hashOf(token))
        .where('revoked_at', 'is', null)
        .executeTakeFirst(),
    );
    if (!row.ok) return row;
    const found = row.value;
    if (found === undefined || !mounts.has(found.mount_id) || holdsSecret(found.text, secrets))
      return ok(undefined);
    return ok({ title: found.title, text: found.text, createdAt: found.created_at });
  };
}
