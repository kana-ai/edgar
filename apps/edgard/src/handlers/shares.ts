import type { Scope } from '@edgar/access';
import { err, ok, problem, type Environment, type Problem, type Result } from '@edgar/core';
import { read, transaction, type Database } from '@edgar/database';
import { sql } from 'kysely';
import { secretsOf } from '../cards/ports';
import { errors } from '../error';

/** The shortest secret a shared text is checked for; a shorter value, such as `on`, would refuse ordinary text. */
const shortestSecret = 8;

/** The longest text a link shares. */
const longestText = 400_000;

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
 * Builds the share of a text: refused when it holds a workspace secret, else kept under a random token whose link anyone may open.
 * @param dependencies The database, the public address and the secrets.
 * @returns The share.
 */
export function createShare(dependencies: ShareDependencies): Share {
  const { database, secrets } = dependencies;
  return async (mountId, scope, text) => {
    if (text.length === 0 || text.length > longestText)
      return err(problem(errors, 'error_share_invalid', { length: text.length }));
    if (holdsSecret(text, secrets)) return err(problem(errors, 'error_share_secret'));
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
    const member = scope.principal.kind === 'member' ? scope.principal.member : null;
    const kept = await transaction(database, async (open) => {
      await open
        .insertInto('shares')
        .values({ token, mount_id: mountId, title: titleOf(text), text, created_by: member })
        .execute();
      return ok(undefined);
    });
    if (!kept.ok) return kept;
    return ok({ token, url: `${dependencies.publicAddress ?? ''}/pub/x/${token}` });
  };
}

/** Stops a public link a mount made. */
export type Unshare = (mountId: string, token: string) => Promise<Result<undefined, Problem>>;

/**
 * Builds the stop of a public link: the mount's own token is marked stopped, once; a token of another mount, or none, is error_share_unknown.
 * @param dependencies The database.
 * @returns The stop.
 */
export function createUnshare(dependencies: Pick<ShareDependencies, 'database'>): Unshare {
  const { database } = dependencies;
  return async (mountId, token) =>
    transaction(database, async (open) => {
      const stopped = await open
        .updateTable('shares')
        .set({ revoked_at: sql<Date>`coalesce(revoked_at, now())` })
        .where('token', '=', token)
        .where('mount_id', '=', mountId)
        .returning('token')
        .executeTakeFirst();
      return stopped === undefined
        ? err(problem(errors, 'error_share_unknown', { mount: mountId }))
        : ok(undefined);
    });
}

/** Finds a shared text by its token, or undefined when its page answers not found. */
export type FindShare = (token: string) => Promise<Result<SharedText | undefined, Problem>>;

/**
 * Builds the read behind a public page: a token not stopped, whose text holds no workspace secret now, since the secrets may have changed since it was shared.
 * @param dependencies The database and the secrets.
 * @returns The read.
 */
export function createFindShare(
  dependencies: Pick<ShareDependencies, 'database' | 'secrets'>,
): FindShare {
  const { database, secrets } = dependencies;
  return async (token) => {
    if (!/^[0-9a-f]{32}$/.test(token)) return ok(undefined);
    const row = await read(database, (reader) =>
      reader
        .selectFrom('shares')
        .select(['title', 'text', 'created_at'])
        .where('token', '=', token)
        .where('revoked_at', 'is', null)
        .executeTakeFirst(),
    );
    if (!row.ok) return row;
    if (row.value === undefined || holdsSecret(row.value.text, secrets)) return ok(undefined);
    return ok({ title: row.value.title, text: row.value.text, createdAt: row.value.created_at });
  };
}
