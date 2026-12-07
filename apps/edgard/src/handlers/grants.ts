import type { Scope } from '@edgar/access';
import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { errors } from '../error';
import type { Handler, ParsedOf } from '../http/pipeline';
import { memberOf } from './access';
import { hashOf } from './tokens';

/** How long a code stands between the member allowing and the app exchanging it. */
const codeLifetimeMs = 120_000;

/** What a connection's tokens may do: read, capping the member at Viewer, or act with their roles. */
type Access = 'read' | 'write';

/** An app that registered itself to connect, as the consent page reads it. */
interface OauthClient {
  readonly id: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
}

/** A code a member allowed an app, as the token exchange reads it once. */
export interface AllowedCode {
  readonly clientId: string;
  readonly clientName: string;
  readonly memberId: string;
  readonly redirectUri: string;
  readonly challenge: string;
  readonly access: Access;
  readonly expiresAt: Date;
}

/** The hashes of a connection's new access and refresh tokens, and when the access token expires. */
export interface Minted {
  readonly accessHash: Buffer;
  readonly refreshHash: Buffer;
  readonly expiresAt: Date;
}

/** Where OAuth keeps apps, codes and connections; a connection is a row of access_tokens, so `/mcp` signs it in as any token. */
export interface GrantStore {
  /** Registers an app and answers its id. */
  readonly register: (
    name: string,
    redirectUris: readonly string[],
  ) => Promise<Result<string, Problem>>;
  /** Finds an app by its id. */
  readonly client: (id: string) => Promise<Result<OauthClient | undefined, Problem>>;
  /** Keeps a code by its hash, and drops expired ones. */
  readonly keep: (
    hash: Buffer,
    code: Omit<AllowedCode, 'clientName'>,
  ) => Promise<Result<undefined, Problem>>;
  /** Takes a code by its hash and deletes it, so it is exchanged at most once. */
  readonly take: (hash: Buffer) => Promise<Result<AllowedCode | undefined, Problem>>;
  /** Stores the connection of a taken code, named after its app. */
  readonly connect: (code: AllowedCode, minted: Minted) => Promise<Result<undefined, Problem>>;
  /** Replaces the tokens of a live connection of the app by its refresh token's hash; answers its access, or undefined when none holds it. */
  readonly rotate: (
    refreshHash: Buffer,
    clientId: string,
    minted: Minted,
  ) => Promise<Result<Access | undefined, Problem>>;
  /** Revokes the connection of the app that holds a token, by the hash of its access or refresh token; a token no connection of the app holds changes nothing. */
  readonly revoke: (hash: Buffer, clientId: string) => Promise<Result<undefined, Problem>>;
}

/**
 * Builds the OAuth store over the database.
 * @param database The typed database.
 * @returns The store.
 */
export function createGrantStore(database: Database): GrantStore {
  return {
    register: async (name, redirectUris) => {
      const row = await read(database, (writer) =>
        writer
          .insertInto('oauth_clients')
          .values({ name, redirect_uris: [...redirectUris] })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
      return row.ok ? ok(row.value.id) : row;
    },
    client: async (id) => {
      const row = await read(database, (reader) =>
        reader
          .selectFrom('oauth_clients')
          .select(['id', 'name', 'redirect_uris'])
          .where('id', '=', id)
          .executeTakeFirst(),
      );
      if (!row.ok) return row;
      return ok(
        row.value === undefined
          ? undefined
          : { id: row.value.id, name: row.value.name, redirectUris: row.value.redirect_uris },
      );
    },
    keep: (hash, code) => keepCode(database, hash, code),
    take: (hash) => takeCode(database, hash),
    connect: async (code, minted) =>
      read(database, async (writer) => {
        await writer
          .insertInto('access_tokens')
          .values({
            member_id: code.memberId,
            name: code.clientName,
            hash: minted.accessHash,
            access: code.access,
            client_id: code.clientId,
            refresh_hash: minted.refreshHash,
            expires_at: minted.expiresAt,
          })
          .execute();
        return undefined;
      }),
    rotate: (refreshHash, clientId, minted) =>
      rotateTokens(database, refreshHash, clientId, minted),
    revoke: (hash, clientId) => revokeTokens(database, hash, clientId),
  };
}

/**
 * Keeps a code by its hash, after dropping every expired one.
 * @param database The typed database.
 * @param hash The code's SHA-256.
 * @param code What the member allowed.
 * @returns Nothing, or the database failure.
 */
async function keepCode(
  database: Database,
  hash: Buffer,
  code: Omit<AllowedCode, 'clientName'>,
): Promise<Result<undefined, Problem>> {
  return read(database, async (writer) => {
    await writer
      .deleteFrom('oauth_codes')
      .where('expires_at', '<', sql<Date>`now()`)
      .execute();
    await writer
      .insertInto('oauth_codes')
      .values({
        hash,
        client_id: code.clientId,
        member_id: code.memberId,
        redirect_uri: code.redirectUri,
        challenge: code.challenge,
        access: code.access,
        expires_at: code.expiresAt,
      })
      .execute();
    return undefined;
  });
}

/**
 * Deletes a code by its hash and answers what it held, with its app's name.
 * @param database The typed database.
 * @param hash The code's SHA-256.
 * @returns The code, undefined when none is kept, or the database failure.
 */
async function takeCode(
  database: Database,
  hash: Buffer,
): Promise<Result<AllowedCode | undefined, Problem>> {
  const row = await read(database, (writer) =>
    writer
      .deleteFrom('oauth_codes')
      .using('oauth_clients')
      .whereRef('oauth_clients.id', '=', 'oauth_codes.client_id')
      .where('oauth_codes.hash', '=', hash)
      .returning([
        'oauth_codes.client_id',
        'oauth_clients.name',
        'oauth_codes.member_id',
        'oauth_codes.redirect_uri',
        'oauth_codes.challenge',
        'oauth_codes.access',
        'oauth_codes.expires_at',
      ])
      .executeTakeFirst(),
  );
  if (!row.ok || row.value === undefined) return row.ok ? ok(undefined) : row;
  const taken = row.value;
  return ok({
    clientId: taken.client_id,
    clientName: taken.name,
    memberId: taken.member_id,
    redirectUri: taken.redirect_uri,
    challenge: taken.challenge,
    access: taken.access,
    expiresAt: taken.expires_at,
  });
}

/**
 * Replaces a live connection's tokens in one statement, so a refresh token works once: the connection must be the app's, not revoked, and of a member not taken out.
 * @param database The typed database.
 * @param refreshHash The SHA-256 of the refresh token sent.
 * @param clientId The app that sent it.
 * @param minted The new tokens.
 * @returns The connection's access, undefined when no live connection holds the token, or the database failure.
 */
async function rotateTokens(
  database: Database,
  refreshHash: Buffer,
  clientId: string,
  minted: Minted,
): Promise<Result<Access | undefined, Problem>> {
  const row = await read(database, (writer) =>
    writer
      .updateTable('access_tokens')
      .set({
        hash: minted.accessHash,
        refresh_hash: minted.refreshHash,
        expires_at: minted.expiresAt,
      })
      .where('refresh_hash', '=', refreshHash)
      .where('client_id', '=', clientId)
      .where('revoked_at', 'is', null)
      .where(
        'member_id',
        'in',
        writer.selectFrom('members').select('id').where('archived_at', 'is', null),
      )
      .returning('access')
      .executeTakeFirst(),
  );
  return row.ok ? ok(row.value?.access) : row;
}

/**
 * Revokes the connection of an app that holds a token as its access or its refresh token; one already revoked keeps when it was.
 * @param database The typed database.
 * @param hash The SHA-256 of the token sent.
 * @param clientId The app that sent it.
 * @returns Nothing, also when no connection of the app holds the token, or the database failure.
 */
async function revokeTokens(
  database: Database,
  hash: Buffer,
  clientId: string,
): Promise<Result<undefined, Problem>> {
  return read(database, async (writer) => {
    await writer
      .updateTable('access_tokens')
      .set({ revoked_at: sql<Date>`coalesce(revoked_at, now())` })
      .where((token) => token.or([token('hash', '=', hash), token('refresh_hash', '=', hash)]))
      .where('client_id', '=', clientId)
      .execute();
    return undefined;
  });
}

/**
 * Tells whether an app registered the address it asks to return to: the same text, or for plain http on loopback the same address on any port, since a native app listens on a port it picks each time.
 * @param redirectUris The addresses the app registered.
 * @param asked The address it asks for, already checked as a return address.
 * @returns True when it registered it.
 */
function registered(redirectUris: readonly string[], asked: string): boolean {
  const wanted = new URL(asked);
  return redirectUris.some((uri) => {
    if (uri === asked) return true;
    const known = new URL(uri);
    return (
      known.protocol === 'http:' &&
      wanted.protocol === 'http:' &&
      known.hostname === wanted.hostname &&
      known.pathname === wanted.pathname &&
      known.search === wanted.search
    );
  });
}

/**
 * Adds parameters to the address an app returns to, keeping its own.
 * @param redirectUri The address.
 * @param parameters The parameters; one left undefined is not added.
 * @returns The address with them.
 */
function returnAddress(
  redirectUri: string,
  parameters: Readonly<Record<string, string | undefined>>,
): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(parameters)) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  return url.href;
}

/**
 * Finds the member asking and the app they would allow, refusing an app that is not registered or an address it did not register.
 * @param store The OAuth store.
 * @param input The request as the consent page read it.
 * @param scope Who asks.
 * @returns The member and the app, or why the request is refused.
 */
async function requested(
  store: GrantStore,
  input: ParsedOf<'connectionsCheck'>,
  scope: Scope,
): Promise<Result<{ readonly member: MemberId; readonly client: OauthClient }, Problem>> {
  const member = memberOf(scope);
  if (member === undefined) return err(problem(errors, 'error_token_member_only'));
  const client = await store.client(input.clientId);
  if (!client.ok) return client;
  if (client.value === undefined) return err(problem(errors, 'error_connection_client_unknown'));
  if (!registered(client.value.redirectUris, input.redirectUri)) {
    return err(problem(errors, 'error_connection_redirect_mismatch'));
  }
  return ok({ member, client: client.value });
}

/** What the connection handlers need: the OAuth store, the issuer every reply names, and the clock codes expire by. */
interface ConnectionDependencies {
  readonly store: GrantStore;
  readonly issuer: string;
  readonly now?: () => number;
}

/**
 * Builds the handler the consent page reads a request with: the app's name, where it returns you, and the address that tells it you said no.
 * @param dependencies The store and the issuer.
 * @returns The handler.
 */
export function createConnectionsCheck(
  dependencies: ConnectionDependencies,
): Handler<'connectionsCheck'> {
  const { store, issuer } = dependencies;
  return async (input, context) => {
    const found = await requested(store, input, context.scope);
    if (!found.ok) return found;
    const url = new URL(input.redirectUri);
    return ok({
      clientName: found.value.client.name,
      returnsTo: `${url.protocol}//${url.host}`,
      denied: returnAddress(input.redirectUri, {
        error: 'access_denied',
        state: input.state,
        iss: issuer,
      }),
    });
  };
}

/**
 * Builds the handler that allows a connection: it keeps a one-time code, by its hash, for two minutes, and answers the address that returns it to the app with the request's state; a connection that acts needs Operator or Admin somewhere.
 * @param dependencies The store, the issuer and the clock.
 * @returns The handler.
 */
export function createConnectionsAllow(
  dependencies: ConnectionDependencies,
): Handler<'connectionsAllow'> {
  const { store, issuer } = dependencies;
  const now = dependencies.now ?? Date.now;
  return async (input, context) => {
    const found = await requested(store, input, context.scope);
    if (!found.ok) return found;
    if (input.access === 'write' && !context.scope.holdsAtLeast('operator')) {
      return err(problem(errors, 'error_token_write_denied'));
    }
    const code = randomBytes(32).toString('base64url');
    const kept = await store.keep(hashOf(code), {
      clientId: found.value.client.id,
      memberId: found.value.member,
      redirectUri: input.redirectUri,
      challenge: input.codeChallenge,
      access: input.access,
      expiresAt: new Date(now() + codeLifetimeMs),
    });
    if (!kept.ok) return kept;
    return ok({
      redirect: returnAddress(input.redirectUri, { code, state: input.state, iss: issuer }),
    });
  };
}
