import type { Scope } from '@edgar/access';
import type { OutputOf } from '@edgar/contracts';
import {
  err,
  ok,
  problem,
  type Authentication,
  type MemberId,
  type Problem,
  type Result,
} from '@edgar/core';
import { read, type AccessTokensTable, type Database } from '@edgar/database';
import { createHash, randomBytes } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import type { Logger } from '../process/logger';
import { memberOf } from './access';

/** A token's whole text: `edgar_pat_` and 32 random bytes as base64url, so a leaked one is easy to tell from other secrets. */
const tokenShape = /^edgar_pat_[A-Za-z0-9_-]{43}$/;

/** How long a token's stored last use stands before a newer use is written, so a burst of calls writes once. */

/** The most tokens a list shows, newest first. */
const listed = 200;

const columns = ['id', 'name', 'access', 'created_at', 'last_used_at', 'revoked_at'] as const;

/** A token row as its owner sees it, never its hash. */
type TokenRow = Pick<Selectable<AccessTokensTable>, (typeof columns)[number]>;

/** The member a stored token speaks for, and what it may do. */
export interface FoundToken {
  readonly subject: string;
  readonly email: string;
  readonly access: 'read' | 'write';
}

/** Finds the member of a token that is not revoked or expired, by the SHA-256 of its text; undefined when no such token is stored. */
export type FindToken = (hash: Buffer) => Promise<Result<FoundToken | undefined, Problem>>;

/**
 * Hashes a token's text: only the hash is stored, so a copy of the database opens nothing.
 * @param token The token's text.
 * @returns Its SHA-256.
 */
export function hashOf(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

/**
 * Makes a new token's text: `edgar_pat_` and 32 random bytes, so logs, transcripts and pushes redact it like every token.
 * @returns The text.
 */
export function mintToken(): string {
  return `edgar_pat_${randomBytes(32).toString('base64url')}`;
}

/**
 * Reads the token of an `Authorization: Bearer` header.
 * @param headers The request headers.
 * @returns The token, or undefined when the header is missing, of another scheme or not shaped like a token.
 */
function tokenOf(headers: Headers): string | undefined {
  const token = /^Bearer (\S+)$/i.exec(headers.get('authorization') ?? '')?.[1];
  return token !== undefined && tokenShape.test(token) ? token : undefined;
}

/**
 * Builds the sign-in of personal access tokens, which edgard mounts on `/mcp` only: the member a stored token speaks for, read only when the token is, and marked as a token so it never answers or approves.
 * @param find The token store.
 * @returns The authentication; a missing, malformed, unknown or revoked token is `error_token_invalid`.
 */
export function createTokenAuthentication(find: FindToken): Authentication {
  return async (headers) => {
    const token = tokenOf(headers);
    if (token === undefined) return err(problem(errors, 'error_token_invalid'));
    const found = await find(hashOf(token));
    if (!found.ok) return found;
    if (found.value === undefined) return err(problem(errors, 'error_token_invalid'));
    const { subject, email, access } = found.value;
    return ok({ subject, email, readOnly: access === 'read', viaToken: true });
  };
}

/**
 * Records that a token was used now, unless a use within the last minute is already stored.
 * @param database The typed database.
 * @param id The token.
 * @returns Nothing, or the database failure.
 */
async function markUsed(database: Database, id: string): Promise<Result<undefined, Problem>> {
  return read(database, async (writer) => {
    await writer
      .updateTable('access_tokens')
      .set({ last_used_at: sql<Date>`now()` })
      .where('id', '=', id)
      .where((row) =>
        row.or([
          row('last_used_at', 'is', null),
          row('last_used_at', '<', sql<Date>`now() - interval '1 minute'`),
        ]),
      )
      .execute();
    return undefined;
  });
}

/**
 * Builds the token store over the database: a token that is not revoked or expired, of a member not taken out, and its last use written at most once a minute by the database clock; a failed lookup is logged and answered, a failed write is logged and never refuses the request.
 * @param database The typed database.
 * @param log Where a failed lookup or write goes.
 * @returns The store.
 */
export function createFindToken(database: Database, log: Logger): FindToken {
  return async (hash) => {
    const row = await read(database, (reader) =>
      reader
        .selectFrom('access_tokens')
        .innerJoin('members', 'members.id', 'access_tokens.member_id')
        .select(['access_tokens.id', 'access_tokens.access', 'members.identity', 'members.email'])
        .where('access_tokens.hash', '=', hash)
        .where('access_tokens.revoked_at', 'is', null)
        .where((token) =>
          token.or([
            token('access_tokens.expires_at', 'is', null),
            token('access_tokens.expires_at', '>', sql<Date>`now()`),
          ]),
        )
        .where('members.archived_at', 'is', null)
        .executeTakeFirst(),
    );
    if (!row.ok) {
      log.log('warn', 'token_find_failed', { code: row.error.code });
      return row;
    }
    if (row.value === undefined) return ok(undefined);
    const { id, access, identity, email } = row.value;
    const marked = await markUsed(database, id);
    if (!marked.ok) log.log('warn', 'token_used_failed', { code: marked.error.code });
    return ok({ subject: identity, email, access });
  };
}

/**
 * Reads the member a scope speaks for; the local socket has no tokens.
 * @param scope Who asks.
 * @returns The member, or `error_token_member_only`.
 */
function ownerOf(scope: Scope): Result<MemberId, Problem> {
  const member = memberOf(scope);
  return member === undefined ? err(problem(errors, 'error_token_member_only')) : ok(member);
}

/**
 * Shapes a token row for its owner.
 * @param row The row.
 * @returns The route's token.
 */
function shown(row: TokenRow): OutputOf<'tokensRevoke'> {
  return {
    tokenId: row.id,
    name: row.name,
    access: row.access,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
  };
}

/** What the token handlers need: the database, and the address links start with, which names where `/mcp` is. */
export interface TokenDependencies {
  readonly database: Database;
  readonly publicAddress?: string | undefined;
}

/**
 * Builds the handler that lists the caller's own live tokens, newest first, never a hash, with the address of `/mcp`; a revoked token is left out, so revoked ones never push a live one past the limit.
 * @param dependencies The database and the public address.
 * @returns The handler.
 */
export function createTokensList(dependencies: TokenDependencies): Handler<'tokensList'> {
  const { database, publicAddress } = dependencies;
  return async (_input, context) => {
    const owner = ownerOf(context.scope);
    if (!owner.ok) return owner;
    const rows = await read(database, (reader) =>
      reader
        .selectFrom('access_tokens')
        .select(columns)
        .where('member_id', '=', owner.value)
        .where('revoked_at', 'is', null)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(listed)
        .execute(),
    );
    if (!rows.ok) return rows;
    return ok({
      tokens: rows.value.map(shown),
      address: publicAddress === undefined ? null : `${publicAddress}/mcp`,
    });
  };
}

/**
 * Builds the handler that makes one of the caller's tokens and answers its text this once; a token that acts needs Operator or Admin somewhere.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createTokensCreate(
  dependencies: Pick<TokenDependencies, 'database'>,
): Handler<'tokensCreate'> {
  const { database } = dependencies;
  return async (input, context) => {
    const owner = ownerOf(context.scope);
    if (!owner.ok) return owner;
    if (input.access === 'write' && !context.scope.holdsAtLeast('operator')) {
      return err(problem(errors, 'error_token_write_denied'));
    }
    const token = mintToken();
    const row = await read(database, (writer) =>
      writer
        .insertInto('access_tokens')
        .values({
          member_id: owner.value,
          name: input.name,
          hash: hashOf(token),
          access: input.access,
        })
        .returning(columns)
        .executeTakeFirstOrThrow(),
    );
    return row.ok ? ok({ ...shown(row.value), token }) : row;
  };
}

/**
 * Builds the handler that revokes one of the caller's tokens, at once and for good; revoking it again keeps the first time, and another member's token is not found.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createTokensRevoke(
  dependencies: Pick<TokenDependencies, 'database'>,
): Handler<'tokensRevoke'> {
  const { database } = dependencies;
  return async (input, context) => {
    const owner = ownerOf(context.scope);
    if (!owner.ok) return owner;
    const row = await read(database, (writer) =>
      writer
        .updateTable('access_tokens')
        .set({ revoked_at: sql<Date>`coalesce(revoked_at, now())` })
        .where('id', '=', input.tokenId)
        .where('member_id', '=', owner.value)
        .returning(columns)
        .executeTakeFirst(),
    );
    if (!row.ok) return row;
    return row.value === undefined
      ? err(problem(errors, 'error_token_not_found', { token: input.tokenId }))
      : ok(shown(row.value));
  };
}
