import { localScope } from '@edgar/access';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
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
const find = createFindShare({ database, secrets: [secret] });
const scope = localScope();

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
    expect(
      await database
        .selectFrom('shares')
        .select('token')
        .where('text', 'like', '%sk-test%')
        .execute(),
    ).toEqual([]);
  });

  test('stop a link only for its own mount, after which its page is not found', async () => {
    const shared = await share('releases', scope, 'notes');
    if (!shared.ok) throw new Error(shared.error.code);
    const other = await unshare('changelog', shared.value.token);
    expect(!other.ok && other.error.code).toBe('error_share_unknown');
    expect(await unshare('releases', shared.value.token)).toEqual({ ok: true, value: undefined });
    expect(await unshare('releases', shared.value.token)).toEqual({ ok: true, value: undefined });
    expect(await find(shared.value.token)).toEqual({ ok: true, value: undefined });
    const unknown = await unshare('releases', 'c'.repeat(32));
    expect(!unknown.ok && unknown.error.code).toBe('error_share_unknown');
  });

  test('hide a text that holds a secret set after it was shared, and a token of the wrong shape', async () => {
    const member = (await contextOf('ada@example.com', { default_role: 'viewer' })).scope;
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
      .where('token', '=', shared.value.token)
      .executeTakeFirstOrThrow();
    expect(row.created_by).toBe(member.key);
    const later = createFindShare({ database, secrets: ['sk-later-0123456789'] });
    expect(await later(shared.value.token)).toEqual({ ok: true, value: undefined });
    expect(await find('not-a-token')).toEqual({ ok: true, value: undefined });
  });
});
