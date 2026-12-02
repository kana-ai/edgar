import { localScope } from '@edgar/access';
import { memberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, setSystemTime, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import {
  createFindToken,
  createTokenAuthentication,
  createTokensCreate,
  createTokensList,
  createTokensRevoke,
} from '../../src/handlers/tokens';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const access = {
  grants: [
    { email: 'ada@example.com', role: 'operator' as const },
    { email: 'bo@example.com', role: 'viewer' as const },
    { email: 'cy@example.com', role: 'viewer' as const },
    { email: 'di@example.com', role: 'viewer' as const },
  ],
};
const dependencies = { database, publicAddress: 'https://edgar.example.com' };
const create = createTokensCreate(dependencies);
const list = createTokensList(dependencies);
const revoke = createTokensRevoke(dependencies);
const warnings: string[] = [];
const authenticate = createTokenAuthentication(
  createFindToken(database, {
    log: (_level, message) => {
      warnings.push(message);
    },
  }),
);

/**
 * Stores a member who signed in.
 * @param email Their email.
 * @returns Their id.
 */
async function memberWith(email: string) {
  const row = await database
    .insertInto('members')
    .values({ identity: `subject:${email}`, email, display_name: email })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

const ada = await contextOf('ada@example.com', access, await memberWith('ada@example.com'));
const bo = await contextOf('bo@example.com', access, await memberWith('bo@example.com'));
const cy = await contextOf('cy@example.com', access, await memberWith('cy@example.com'));
const di = await contextOf('di@example.com', access, await memberWith('di@example.com'));
const local = { scope: localScope(), signal: new AbortController().signal };

/**
 * Builds the headers that carry a token.
 * @param token The token's text.
 * @returns The headers.
 */
function bearer(token: string): Headers {
  return new Headers({ authorization: `Bearer ${token}` });
}

/**
 * Reads when a token was last used.
 * @param id The token.
 * @returns The stored time, or null.
 */
async function usedAt(id: string): Promise<Date | null> {
  const row = await database
    .selectFrom('access_tokens')
    .select('last_used_at')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return row.last_used_at;
}

describe('access tokens', () => {
  test('makes a token whose text is answered once and whose SHA-256 alone is stored', async () => {
    const made = await create({ name: 'laptop', access: 'write' }, ada);
    if (!made.ok) throw new Error(made.error.code);
    const row = await database
      .selectFrom('access_tokens')
      .selectAll()
      .where('id', '=', made.value.tokenId)
      .executeTakeFirstOrThrow();
    expect({
      shape: /^edgar_pat_[A-Za-z0-9_-]{43}$/.test(made.value.token),
      hash: row.hash.equals(createHash('sha256').update(made.value.token).digest()),
      stored: Object.values(row).some((value) => value === made.value.token),
      access: row.access,
    }).toEqual({ shape: true, hash: true, stored: false, access: 'write' });
  });

  test('signs in as the member of a token, read only for a read token', async () => {
    const made = await create({ name: 'reader', access: 'read' }, ada);
    if (!made.ok) throw new Error(made.error.code);
    expect(await authenticate(bearer(made.value.token))).toEqual({
      ok: true,
      value: {
        subject: 'subject:ada@example.com',
        email: 'ada@example.com',
        readOnly: true,
        viaToken: true,
      },
    });
  });

  test('refuses a token that acts for a Viewer everywhere, and gives them a read token', async () => {
    const refused = await create({ name: 'acts', access: 'write' }, bo);
    const reads = await create({ name: 'reads', access: 'read' }, bo);
    expect([refused.ok ? 'made' : refused.error.code, reads.ok]).toEqual([
      'error_token_write_denied',
      true,
    ]);
  });

  test('lists only the caller’s own tokens, newest first, with the address of /mcp and never a hash', async () => {
    await create({ name: 'older', access: 'read' }, cy);
    await create({ name: 'newer', access: 'read' }, cy);
    await create({ name: 'theirs', access: 'read' }, bo);
    const listed = await list({}, cy);
    if (!listed.ok) throw new Error(listed.error.code);
    expect({
      names: listed.value.tokens.map((token) => token.name),
      address: listed.value.address,
      keys: Object.keys(listed.value.tokens[0] ?? {}).sort(),
    }).toEqual({
      names: ['newer', 'older'],
      address: 'https://edgar.example.com/mcp',
      keys: ['access', 'createdAt', 'lastUsedAt', 'name', 'revokedAt', 'tokenId'],
    });
  });

  test('revokes the caller’s own token for good, and finds no token of another member', async () => {
    const made = await create({ name: 'short', access: 'read' }, ada);
    if (!made.ok) throw new Error(made.error.code);
    const stolen = await revoke({ tokenId: made.value.tokenId }, bo);
    const before = await authenticate(bearer(made.value.token));
    const revoked = await revoke({ tokenId: made.value.tokenId }, ada);
    const again = await revoke({ tokenId: made.value.tokenId }, ada);
    const after = await authenticate(bearer(made.value.token));
    expect({
      stolen: stolen.ok ? 'revoked' : stolen.error.code,
      before: before.ok,
      revoked: revoked.ok && revoked.value.revokedAt !== null,
      same: revoked.ok && again.ok && again.value.revokedAt === revoked.value.revokedAt,
      after: after.ok ? 'accepted' : after.error.code,
    }).toEqual({
      stolen: 'error_token_not_found',
      before: true,
      revoked: true,
      same: true,
      after: 'error_token_invalid',
    });
  });

  test('writes the last use at most once a minute', async () => {
    const made = await create({ name: 'busy', access: 'read' }, ada);
    if (!made.ok) throw new Error(made.error.code);
    await authenticate(bearer(made.value.token));
    const first = await usedAt(made.value.tokenId);
    await authenticate(bearer(made.value.token));
    const second = await usedAt(made.value.tokenId);
    await database
      .updateTable('access_tokens')
      .set({ last_used_at: sql<Date>`now() - interval '2 minutes'` })
      .where('id', '=', made.value.tokenId)
      .execute();
    const aged = await usedAt(made.value.tokenId);
    await authenticate(bearer(made.value.token));
    const third = await usedAt(made.value.tokenId);
    expect({
      first: first !== null,
      kept: second?.getTime() === first?.getTime(),
      renewed: (third?.getTime() ?? 0) > (aged?.getTime() ?? Infinity),
      warnings,
    }).toEqual({ first: true, kept: true, renewed: true, warnings: [] });
  });

  test('lists no revoked token, so revoked ones never push a live one out of the list', async () => {
    await create({ name: 'live', access: 'read' }, di);
    const gone = await create({ name: 'gone', access: 'read' }, di);
    if (!gone.ok) throw new Error(gone.error.code);
    await revoke({ tokenId: gone.value.tokenId }, di);
    const listed = await list({}, di);
    expect(listed.ok && listed.value.tokens.map((token) => token.name)).toEqual(['live']);
  });

  test('judges a minute by the database clock, not the server clock', async () => {
    const made = await create({ name: 'skewed', access: 'read' }, ada);
    if (!made.ok) throw new Error(made.error.code);
    await database
      .updateTable('access_tokens')
      .set({ last_used_at: sql<Date>`now() - interval '90 seconds'` })
      .where('id', '=', made.value.tokenId)
      .execute();
    const aged = await usedAt(made.value.tokenId);
    setSystemTime(new Date(Date.now() - 120_000));
    try {
      await authenticate(bearer(made.value.token));
    } finally {
      setSystemTime();
    }
    const after = await usedAt(made.value.tokenId);
    expect((after?.getTime() ?? 0) > (aged?.getTime() ?? Infinity)).toBe(true);
  });

  test('refuses the local socket, which has no tokens', async () => {
    const results = await Promise.all([
      list({}, local),
      create({ name: 'socket', access: 'read' }, local),
      revoke({ tokenId: '0195f0a0-0000-7000-8000-000000000001' }, local),
    ]);
    expect(results.map((result) => (result.ok ? 'served' : result.error.code))).toEqual([
      'error_token_member_only',
      'error_token_member_only',
      'error_token_member_only',
    ]);
  });
});
