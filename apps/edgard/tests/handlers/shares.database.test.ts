import { localScope } from '@edgar/access';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createFindShare, createShare, createUnshare } from '../../src/handlers/shares';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const secret = 'sk-test-0123456789abcdef';
const share = createShare({
  database,
  publicAddress: 'https://edgar.example.com',
  secrets: [secret],
});
const unshare = createUnshare({ database });
const loaded = new Set(['releases', 'changelog']);
const find = createFindShare({ database, secrets: [secret], mounts: loaded });
const scope = localScope();

/**
 * Hashes a token as the shares table keeps it.
 * @param token The token.
 * @returns Its SHA-256 in hex.
 */
const sha256 = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Reads the audit entries of the shares, oldest first.
 * @returns Each entry's action, target and link.
 */
const shareAudit = async () =>
  (
    await database
      .selectFrom('audit_log')
      .select(['action', 'target', 'detail'])
      .where('action', 'like', 'share.%')
      .orderBy('at')
      .execute()
  ).map((entry) => ({ action: entry.action, target: entry.target, detail: entry.detail }));

describe('the share ports', () => {
  test('share a text at a public link and read it back with its title', async () => {
    const shared = await share('releases', scope, '# Notes 2.4\n\n- fixed');
    if (!shared.ok) throw new Error(shared.error.code);
    expect(shared.value.token).toMatch(/^[0-9a-f]{32}$/);
    expect(shared.value.url).toBe(`https://edgar.example.com/pub/x/${shared.value.token}`);
    const found = await find(shared.value.token);
    expect(found.ok && found.value).toMatchObject({
      title: 'Notes 2.4',
      text: '# Notes 2.4\n\n- fixed',
    });
  });

  test('refuse a text that holds a workspace secret, and an empty one', async () => {
    const leaked = await share('releases', scope, `the key is ${secret}`);
    expect(!leaked.ok && leaked.error.code).toBe('error_share_secret');
    const empty = await share('releases', scope, '');
    expect(!empty.ok && empty.error.code).toBe('error_share_invalid');
    const long = await share('releases', scope, 'x'.repeat(400_001));
    expect(!long.ok && long.error.code).toBe('error_share_invalid');
    expect(
      await database
        .selectFrom('shares')
        .select('token_hash')
        .where('text', 'like', '%sk-test%')
        .execute(),
    ).toEqual([]);
  });

  test('stop a link only for its own mount, after which its page is not found', async () => {
    const shared = await share('releases', scope, 'notes');
    if (!shared.ok) throw new Error(shared.error.code);
    const other = await unshare('changelog', scope, shared.value.token);
    expect(!other.ok && other.error.code).toBe('error_share_unknown');
    expect(await unshare('releases', scope, shared.value.token)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await unshare('releases', scope, shared.value.token)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await find(shared.value.token)).toEqual({ ok: true, value: undefined });
    const unknown = await unshare('releases', scope, 'c'.repeat(32));
    expect(!unknown.ok && unknown.error.code).toBe('error_share_unknown');
  });

  test('hide a text that holds a secret set after it was shared, and a token of the wrong shape', async () => {
    const member = (await contextOf('ada@example.com', { default_role: 'operator' })).scope;
    await database
      .insertInto('members')
      .values({
        id: member.key,
        identity: 'iap:ada',
        email: 'ada@example.com',
        display_name: 'Ada',
      })
      .execute();
    const shared = await share('releases', member, 'the new key is sk-later-0123456789');
    if (!shared.ok) throw new Error(shared.error.code);
    const row = await database
      .selectFrom('shares')
      .select('created_by')
      .where('token_hash', '=', sha256(shared.value.token))
      .executeTakeFirstOrThrow();
    expect(row.created_by).toBe(member.key);
    const later = createFindShare({ database, secrets: ['sk-later-0123456789'], mounts: loaded });
    expect(await later(shared.value.token)).toEqual({ ok: true, value: undefined });
    expect(await find('not-a-token')).toEqual({ ok: true, value: undefined });
  });

  test('keep only the hash of a token, and audit a link once when made and once when stopped', async () => {
    const before = (await shareAudit()).length;
    const shared = await share('changelog', scope, '# Hashed');
    if (!shared.ok) throw new Error(shared.error.code);
    const hash = sha256(shared.value.token);
    const rows = await database
      .selectFrom('shares')
      .select('token_hash')
      .where('mount_id', '=', 'changelog')
      .execute();
    expect(rows).toEqual([{ token_hash: hash }]);
    expect(await unshare('changelog', scope, shared.value.token)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await unshare('changelog', scope, shared.value.token)).toEqual({
      ok: true,
      value: undefined,
    });
    expect((await shareAudit()).slice(before)).toEqual([
      { action: 'share.created', target: 'changelog', detail: { link: hash.slice(0, 12) } },
      { action: 'share.revoked', target: 'changelog', detail: { link: hash.slice(0, 12) } },
    ]);
  });

  test('refuse a viewer, whose route may read but never publish', async () => {
    const viewer = (await contextOf('vic@example.com', { default_role: 'viewer' })).scope;
    const refused = await share('releases', viewer, 'notes');
    expect(!refused.ok && refused.error.code).toBe('error_access_denied');
  });

  test('answer not found for a link of a mount the workspace no longer loads', async () => {
    const shared = await share('releases', scope, 'kept after removal');
    if (!shared.ok) throw new Error(shared.error.code);
    const removed = createFindShare({
      database,
      secrets: [secret],
      mounts: new Set(['changelog']),
    });
    expect(await removed(shared.value.token)).toEqual({ ok: true, value: undefined });
    expect((await find(shared.value.token)).ok).toBe(true);
  });

  test('pass on a write the database refuses, and keep no audit entry for it', async () => {
    const before = (await shareAudit()).length;
    const refused = await share('m'.repeat(101), scope, 'notes');
    expect(refused.ok).toBe(false);
    expect((await shareAudit()).length).toBe(before);
  });
});
