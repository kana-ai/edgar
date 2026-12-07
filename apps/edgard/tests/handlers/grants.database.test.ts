import { memberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createGrantStore, type AllowedCode } from '../../src/handlers/grants';
import {
  createFindToken,
  createTokenAuthentication,
  createTokensList,
  createTokensRevoke,
  hashOf,
  mintToken,
} from '../../src/handlers/tokens';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const store = createGrantStore(database);
const authenticate = createTokenAuthentication(createFindToken(database, { log: () => undefined }));
const redirect = 'http://127.0.0.1:4000/callback';

const member = await database
  .insertInto('members')
  .values({ identity: 'subject:ada', email: 'ada@example.com', display_name: 'Ada' })
  .returning('id')
  .executeTakeFirstOrThrow();
const ada = await contextOf(
  'ada@example.com',
  { default_role: 'operator' },
  memberId.parse(member.id),
);

/**
 * Registers an app and builds a code of it for Ada.
 * @param expiresAt When the code expires.
 * @returns The app's id and the code without its name.
 */
async function codeOf(expiresAt: Date): Promise<Omit<AllowedCode, 'clientName'>> {
  const client = await store.register('Desk app', [redirect]);
  if (!client.ok) throw new Error(client.error.code);
  return {
    clientId: client.value,
    memberId: member.id,
    redirectUri: redirect,
    challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    access: 'read',
    expiresAt,
  };
}

/**
 * Makes a connection's token texts and their hashes.
 * @param expiresAt When the access token expires.
 * @returns The texts and what the store keeps.
 */
function minted(expiresAt: Date) {
  const access = mintToken();
  const refresh = mintToken();
  return {
    access,
    refresh,
    hashes: { accessHash: hashOf(access), refreshHash: hashOf(refresh), expiresAt },
  };
}

/**
 * Signs in with a token on /mcp.
 * @param token The token's text.
 * @returns The error code, or `accepted`.
 */
async function signIn(token: string): Promise<string> {
  const result = await authenticate(new Headers({ authorization: `Bearer ${token}` }));
  return result.ok ? 'accepted' : result.error.code;
}

describe('the OAuth store', () => {
  test('finds an app with its return addresses, and none for an unknown id', async () => {
    const client = await store.register('Desk app', [redirect, 'acme-desk://callback.acme/cb']);
    const id = client.ok ? client.value : '';
    const found = await store.client(id);
    const unknown = await store.client('0195f0a0-0000-7000-8000-0000000000ff');
    expect([found, unknown]).toEqual([
      {
        ok: true,
        value: { id, name: 'Desk app', redirectUris: [redirect, 'acme-desk://callback.acme/cb'] },
      },
      { ok: true, value: undefined },
    ]);
  });

  test('gives a code out once, with its app name, and drops expired codes when it keeps one', async () => {
    const code = await codeOf(new Date(Date.now() + 60_000));
    const stale = await codeOf(new Date(Date.now() - 60_000));
    const kept = [
      await store.keep(hashOf('stale-code'), stale),
      await store.keep(hashOf('fresh-code'), code),
    ];
    const first = await store.take(hashOf('fresh-code'));
    const again = await store.take(hashOf('fresh-code'));
    const dropped = await store.take(hashOf('stale-code'));
    expect([kept, first, again, dropped]).toEqual([
      [
        { ok: true, value: undefined },
        { ok: true, value: undefined },
      ],
      { ok: true, value: { ...code, clientName: 'Desk app' } },
      { ok: true, value: undefined },
      { ok: true, value: undefined },
    ]);
  });

  test('signs a connection in on /mcp, lists it by its app name, rotates its tokens once, and refuses it once revoked', async () => {
    const code = await codeOf(new Date(Date.now() + 60_000));
    const first = minted(new Date(Date.now() + 3_600_000));
    const connected = await store.connect({ ...code, clientName: 'Desk app' }, first.hashes);
    const second = minted(new Date(Date.now() + 3_600_000));
    const rotated = await store.rotate(first.hashes.refreshHash, code.clientId, second.hashes);
    const replayed = await store.rotate(
      first.hashes.refreshHash,
      code.clientId,
      minted(new Date()).hashes,
    );
    const signedIn = [await signIn(first.access), await signIn(second.access)];
    const listed = await createTokensList({ database })({}, ada);
    const connection = listed.ok
      ? listed.value.tokens.find((token) => token.name === 'Desk app')
      : undefined;
    const revoked = await createTokensRevoke({ database })(
      { tokenId: connection?.tokenId ?? '' },
      ada,
    );
    const afterRevoke = await store.rotate(
      second.hashes.refreshHash,
      code.clientId,
      minted(new Date()).hashes,
    );
    expect([
      connected.ok,
      rotated,
      replayed,
      signedIn,
      connection?.access,
      revoked.ok,
      afterRevoke,
      await signIn(second.access),
    ]).toEqual([
      true,
      { ok: true, value: 'read' },
      { ok: true, value: undefined },
      ['error_token_invalid', 'accepted'],
      'read',
      true,
      { ok: true, value: undefined },
      'error_token_invalid',
    ]);
  });

  test('refuses an access token past its expiry on /mcp', async () => {
    const code = await codeOf(new Date(Date.now() + 60_000));
    const expired = minted(new Date(Date.now() - 1_000));
    const connected = await store.connect({ ...code, clientName: 'Desk app' }, expired.hashes);
    expect([connected.ok, await signIn(expired.access)]).toEqual([true, 'error_token_invalid']);
  });

  test('revokes a connection by its refresh token or its access token, and only for its own app', async () => {
    const connectionOf = async () => {
      const code = await codeOf(new Date(Date.now() + 60_000));
      const tokens = minted(new Date(Date.now() + 3_600_000));
      await store.connect({ ...code, clientName: 'Desk app' }, tokens.hashes);
      return { clientId: code.clientId, ...tokens };
    };
    const [byRefresh, byAccess] = [await connectionOf(), await connectionOf()];
    const otherApp = await store.revoke(byRefresh.hashes.refreshHash, byAccess.clientId);
    const before = await signIn(byRefresh.access);
    const revoked = [
      await store.revoke(byRefresh.hashes.refreshHash, byRefresh.clientId),
      await store.revoke(byAccess.hashes.accessHash, byAccess.clientId),
      await store.revoke(hashOf('unknown'), byAccess.clientId),
    ];
    const refreshed = await store.rotate(
      byRefresh.hashes.refreshHash,
      byRefresh.clientId,
      minted(new Date()).hashes,
    );
    expect([
      otherApp,
      before,
      revoked,
      refreshed,
      await signIn(byRefresh.access),
      await signIn(byAccess.access),
    ]).toEqual([
      { ok: true, value: undefined },
      'accepted',
      [
        { ok: true, value: undefined },
        { ok: true, value: undefined },
        { ok: true, value: undefined },
      ],
      { ok: true, value: undefined },
      'error_token_invalid',
      'error_token_invalid',
    ]);
  });
});
