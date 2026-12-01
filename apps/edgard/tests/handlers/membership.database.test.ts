import { localScope, rolesOf } from '@edgar/access';
import { routes } from '@edgar/contracts';
import { memberId, type MemberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccountLeave } from '../../src/handlers/membership';
import { parseSettings } from '../../src/handlers/settings';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const folders: string[] = [];

afterAll(async () => {
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
  await fresh.drop();
});

/**
 * Makes a workspace folder holding an edgar.toml with some workspace grants.
 * @param grants Each email's workspace role.
 * @param defaultRole The role of an email with no grant.
 * @returns The folder.
 */
async function workspaceWith(
  grants: Readonly<Record<string, string>>,
  defaultRole = 'none',
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-membership-'));
  folders.push(root);
  const blocks = Object.entries(grants).map(
    ([email, role]) => `[[access.grants]]\nemail = "${email}"\nrole = "${role}"\n`,
  );
  const head = `[workspace]\nname = "acme"\n\n[access]\ndefault_role = "${defaultRole}"\n`;
  await writeFile(join(root, 'edgar.toml'), [head, ...blocks].join('\n'));
  return root;
}

/**
 * Stores a member who signed in.
 * @param email Their email.
 * @returns Their id.
 */
async function memberWith(email: string): Promise<MemberId> {
  const row = await database
    .insertInto('members')
    .values({ identity: `subject:${email}`, email, display_name: email })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

/**
 * Stores a model key of a member.
 * @param member The owner.
 * @param state The key's state.
 * @returns The key's id.
 */
async function keyOf(member: MemberId, state: 'active' | 'retired' = 'active'): Promise<string> {
  const row = await database
    .insertInto('credentials')
    .values({
      member_id: member,
      provider: 'anthropic',
      kind: 'api_key',
      sealed: Buffer.alloc(32, 7),
      state,
      limited_until: null,
      last_checked_at: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Reads the states of some keys, in the order given.
 * @param ids The keys.
 * @returns Their states.
 */
async function statesOf(ids: readonly string[]): Promise<readonly string[]> {
  const rows = await database
    .selectFrom('credentials')
    .select(['id', 'state'])
    .where('id', 'in', ids)
    .execute();
  return ids.map((id) => rows.find((row) => row.id === id)?.state ?? 'missing');
}

/**
 * Reads each email's workspace role from the edgar.toml of a folder.
 * @param root The folder.
 * @param emails The emails.
 * @returns Their roles, in order.
 */
async function rolesIn(root: string, emails: readonly string[]): Promise<readonly string[]> {
  const parsed = parseSettings(await readFile(join(root, 'edgar.toml'), 'utf8'));
  if (!parsed.ok) throw new Error(`edgar.toml did not parse: ${parsed.error.code}`);
  return emails.map((email) => rolesOf(parsed.value.access, email).workspace);
}

/**
 * Leaves the workspace of a folder as a member.
 * @param root The folder.
 * @param email The member's email.
 * @param member The member's id.
 * @returns The handler's answer.
 */
async function leave(root: string, email: string, member: MemberId) {
  const context = await contextOf(email, { default_role: 'viewer' }, member);
  return createAccountLeave({ database, root })({}, context);
}

describe('leaving the workspace', () => {
  test("sets every grant of the caller to none and retires only the caller's keys, once", async () => {
    const [ada, grace] = [
      await memberWith('ada@example.com'),
      await memberWith('grace@example.com'),
    ];
    const keys = [
      await keyOf(ada),
      await keyOf(ada),
      await keyOf(ada, 'retired'),
      await keyOf(grace),
    ];
    const root = await workspaceWith({ 'amy@example.com': 'admin', 'ada@example.com': 'viewer' });
    const first = await leave(root, 'ada@example.com', ada);
    const again = await leave(root, 'ada@example.com', ada);
    expect([
      first.ok && routes.accountLeave.output.parse(first.value),
      again.ok && again.value,
      await rolesIn(root, ['ada@example.com', 'amy@example.com']),
      await statesOf(keys),
    ]).toEqual([
      { left: true, keysRemoved: 2 },
      { left: true, keysRemoved: 0 },
      ['none', 'admin'],
      ['retired', 'retired', 'retired', 'active'],
    ]);
  });

  test('refuses the last admin with error_last_admin, changing no file and no key', async () => {
    const amy = await memberWith('amy@example.com');
    const key = await keyOf(amy);
    const root = await workspaceWith({ 'amy@example.com': 'admin', 'bo@example.com': 'operator' });
    const before = await readFile(join(root, 'edgar.toml'), 'utf8');
    const answer = await leave(root, 'amy@example.com', amy);
    expect([
      answer.ok ? 'left' : answer.error.code,
      await readFile(join(root, 'edgar.toml'), 'utf8'),
      await statesOf([key]),
    ]).toEqual(['error_last_admin', before, ['active']]);
  });

  test('lets an admin leave while another admin is left, by a grant or by the default role', async () => {
    const [cy, dee] = [await memberWith('cy@example.com'), await memberWith('dee@example.com')];
    await memberWith('eve@example.com');
    const granted = await workspaceWith({ 'cy@example.com': 'admin', 'new@example.com': 'admin' });
    const byDefault = await workspaceWith({ 'dee@example.com': 'admin' }, 'admin');
    const answers = [
      await leave(granted, 'cy@example.com', cy),
      await leave(byDefault, 'dee@example.com', dee),
    ];
    expect([
      answers.map((answer) => answer.ok),
      await rolesIn(granted, ['cy@example.com', 'new@example.com']),
      await rolesIn(byDefault, ['dee@example.com', 'eve@example.com']),
    ]).toEqual([
      [true, true],
      ['none', 'admin'],
      ['none', 'admin'],
    ]);
  });

  test('refuses the local socket, which is nobody', async () => {
    const root = await workspaceWith({ 'amy@example.com': 'admin' });
    const answer = await createAccountLeave({ database, root })(
      {},
      { scope: localScope(), signal: new AbortController().signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
  });
});
