import { localScope, rolesOf, storedAccess } from '@edgar/access';
import { AccessSection } from '@edgar/configuration';
import { routes } from '@edgar/contracts';
import { memberId, type MemberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { createMembers } from '../../src/handlers/account';
import {
  createAccountLeave,
  createMemberRemove,
  createMemberRole,
} from '../../src/handlers/membership';
import { createFindToken, createTokenAuthentication } from '../../src/handlers/tokens';
import { contextOf } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

/**
 * Parses an `[access]` section from each email's workspace role.
 * @param grants Each email's workspace role.
 * @param defaultRole The role of an email with no grant.
 * @returns The section.
 */
function accessWith(
  grants: Readonly<Record<string, 'none' | 'viewer' | 'operator' | 'admin'>>,
  defaultRole: 'none' | 'viewer' | 'admin' = 'none',
): AccessSection {
  return AccessSection.parse({
    default_role: defaultRole,
    grants: Object.entries(grants).map(([email, role]) => ({ email, role })),
  });
}

/**
 * Takes every member stored so far out, so a test of the last admin counts only its own members.
 * @returns Nothing.
 */
async function nobodyElse(): Promise<void> {
  await database.updateTable('members').set({ role: 'none' }).execute();
}

/**
 * Stores a member who signed in, with no stored role yet.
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
 * Reads each email's workspace role as it stands now.
 * @param access The seed.
 * @param emails The emails.
 * @returns Their roles, in order.
 */
async function rolesNow(
  access: AccessSection,
  emails: readonly string[],
): Promise<readonly string[]> {
  const now = await storedAccess(database, access);
  return emails.map((email) => rolesOf(now, email).workspace);
}

/**
 * Leaves the workspace as a member.
 * @param access The seed.
 * @param email The member's email.
 * @param member The member's id.
 * @returns The handler's answer.
 */
async function leave(access: AccessSection, email: string, member: MemberId) {
  const context = await contextOf(email, access, member);
  return createAccountLeave({ database, access })({}, context);
}

describe('leaving the workspace', () => {
  test("stores none as the caller's role and retires only the caller's keys", async () => {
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
    const access = accessWith({ 'amy@example.com': 'admin', 'ada@example.com': 'viewer' });
    const first = await leave(access, 'ada@example.com', ada);
    const again = await leave(access, 'ada@example.com', ada);
    expect([
      first.ok && routes.accountLeave.output.parse(first.value),
      again.ok ? 'left' : again.error.code,
      await rolesNow(access, ['ada@example.com', 'amy@example.com']),
      await statesOf(keys),
    ]).toEqual([
      { left: true, keysRemoved: 2 },
      'error_member_not_found',
      ['none', 'admin'],
      ['retired', 'retired', 'retired', 'active'],
    ]);
  });

  test('refuses the last admin with error_last_admin, changing no role and no key', async () => {
    await nobodyElse();
    const amy = await memberWith('amy-last@example.com');
    await memberWith('bo-last@example.com');
    const key = await keyOf(amy);
    const access = accessWith({
      'amy-last@example.com': 'admin',
      'bo-last@example.com': 'operator',
    });
    const answer = await leave(access, 'amy-last@example.com', amy);
    expect([
      answer.ok ? 'left' : answer.error.code,
      await rolesNow(access, ['amy-last@example.com']),
      await statesOf([key]),
    ]).toEqual(['error_last_admin', ['admin'], ['active']]);
  });

  test('lets an admin leave while another member is an admin by edgar.toml or by a stored role', async () => {
    await nobodyElse();
    const [cy, dee] = [await memberWith('cy@example.com'), await memberWith('dee@example.com')];
    const byDefault = await memberWith('eve@example.com');
    const access = accessWith({ 'cy@example.com': 'admin', 'dee@example.com': 'admin' }, 'admin');
    const first = await leave(access, 'cy@example.com', cy);
    await database
      .updateTable('members')
      .set({ role: 'operator' })
      .where('id', '=', byDefault)
      .execute();
    const second = await leave(access, 'dee@example.com', dee);
    expect([first.ok, second.ok ? 'left' : second.error.code]).toEqual([true, 'error_last_admin']);
  });

  test('refuses the local socket, which is nobody', async () => {
    const answer = await createAccountLeave({ database, access: accessWith({}) })(
      {},
      { scope: localScope(), signal: new AbortController().signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
  });
});

describe('an Admin changing roles', () => {
  test('answers when the member was last seen, not that they never were', async () => {
    const access = accessWith({ 'ned@example.com': 'admin', 'gus@example.com': 'viewer' });
    const gus = await memberWith('gus@example.com');
    const seen = new Date('2026-12-01T13:45:00.123Z');
    await database
      .updateTable('members')
      .set({ last_seen_at: seen })
      .where('id', '=', gus)
      .execute();
    const ned = await memberWith('ned@example.com');
    const answer = await createMemberRole({ database, access })(
      { email: 'gus@example.com', role: 'operator' },
      await contextOf('ned@example.com', access, ned),
    );
    expect(answer.ok && routes.memberRole.output.parse(answer.value)).toEqual({
      email: 'gus@example.com',
      role: 'operator',
      lastSeenAt: '2026-12-01T13:45:00.123Z',
    });
  });

  test('gives a member a role that applies at once, also to a member taken out before', async () => {
    const access = accessWith({ 'root@example.com': 'admin', 'fay@example.com': 'viewer' });
    const fay = await memberWith('fay@example.com');
    await database.updateTable('members').set({ role: 'none' }).where('id', '=', fay).execute();
    const root = await memberWith('root@example.com');
    const admin = await contextOf('root@example.com', access, root);
    const answer = await createMemberRole({ database, access })(
      { email: 'fay@example.com', role: 'operator' },
      admin,
    );
    const audited = await database
      .selectFrom('audit_log')
      .select(['actor', 'action', 'detail'])
      .where('target', '=', 'fay@example.com')
      .execute();
    expect([
      answer.ok && routes.memberRole.output.parse(answer.value),
      await rolesNow(access, ['fay@example.com', 'root@example.com']),
      audited,
    ]).toEqual([
      { email: 'fay@example.com', role: 'operator', lastSeenAt: null },
      ['operator', 'admin'],
      [
        {
          actor: root,
          action: 'member.role_changed',
          detail: { before: 'none', after: 'operator' },
        },
      ],
    ]);
  });

  test('refuses an Admin acting on themselves and an email with no member', async () => {
    const access = accessWith({ 'self@example.com': 'admin' });
    const admin = await contextOf('self@example.com', access, await memberWith('self@example.com'));
    const answers = await Promise.all([
      createMemberRole({ database, access })({ email: 'self@example.com', role: 'viewer' }, admin),
      createMemberRemove({ database, access })({ email: 'self@example.com' }, admin),
      createMemberRole({ database, access })(
        { email: 'nobody@example.com', role: 'viewer' },
        admin,
      ),
    ]);
    expect(answers.map((answer) => (answer.ok ? 'ok' : answer.error.code))).toEqual([
      'error_member_own_role',
      'error_member_own_role',
      'error_member_not_found',
    ]);
  });

  test('lets one of two admins demoting each other at once win, and keeps the other an admin', async () => {
    await nobodyElse();
    const access = accessWith({ 'gil@example.com': 'admin', 'hal@example.com': 'admin' });
    const [gil, hal] = [await memberWith('gil@example.com'), await memberWith('hal@example.com')];
    const role = createMemberRole({ database, access });
    const answers = await Promise.all([
      role(
        { email: 'hal@example.com', role: 'viewer' },
        await contextOf('gil@example.com', access, gil),
      ),
      role(
        { email: 'gil@example.com', role: 'viewer' },
        await contextOf('hal@example.com', access, hal),
      ),
    ]);
    const codes = answers.map((answer) => (answer.ok ? 'ok' : answer.error.code)).toSorted();
    const roles = (await rolesNow(access, ['gil@example.com', 'hal@example.com'])).toSorted();
    expect([codes, roles]).toEqual([
      ['error_last_admin', 'ok'],
      ['admin', 'viewer'],
    ]);
  });

  test('takes a member out: no role, no project grant, keys retired, gone from the list', async () => {
    const access = accessWith({ 'ivy@example.com': 'admin', 'jo@example.com': 'operator' });
    const jo = await memberWith('jo@example.com');
    await database
      .insertInto('member_grants')
      .values({ member_id: jo, project: 'web', role: 'admin' })
      .execute();
    await database.updateTable('members').set({ role: 'operator' }).where('id', '=', jo).execute();
    const key = await keyOf(jo);
    const admin = await contextOf('ivy@example.com', access, await memberWith('ivy@example.com'));
    const remove = createMemberRemove({ database, access });
    const first = await remove({ email: 'jo@example.com' }, admin);
    const again = await remove({ email: 'jo@example.com' }, admin);
    const listed = await createMembers({ database, access })({ limit: 50 }, admin);
    const grants = await database
      .selectFrom('member_grants')
      .select('project')
      .where('member_id', '=', jo)
      .execute();
    const audited = await database
      .selectFrom('audit_log')
      .select(['action', 'detail'])
      .where('target', '=', 'jo@example.com')
      .execute();
    expect(audited).toEqual([{ action: 'member.removed', detail: { role: 'operator' } }]);
    expect([
      first.ok && routes.memberRemove.output.parse(first.value),
      again.ok ? 'removed' : again.error.code,
      await statesOf([key]),
      grants,
      listed.ok && listed.value.members.some((member) => member.email === 'jo@example.com'),
    ]).toEqual([
      { removed: true, keysRemoved: 1 },
      'error_member_not_found',
      ['retired'],
      [],
      false,
    ]);
  });
});

describe('access tokens of a member taken out', () => {
  const authenticate = createTokenAuthentication(
    createFindToken(database, { log: () => undefined }),
  );

  /**
   * Stores an access token of a member, as making one does.
   * @param member The owner.
   * @param token The token's text.
   * @returns Nothing.
   */
  async function tokenOf(member: MemberId, token: string): Promise<void> {
    await database
      .insertInto('access_tokens')
      .values({
        member_id: member,
        name: 'laptop',
        hash: createHash('sha256').update(token).digest(),
        access: 'write',
      })
      .execute();
  }

  /**
   * Signs in with a token.
   * @param token The token's text.
   * @returns The sign-in's code, or `accepted`.
   */
  async function signIn(token: string): Promise<string> {
    const result = await authenticate(new Headers({ authorization: `Bearer ${token}` }));
    return result.ok ? 'accepted' : result.error.code;
  }

  test('are revoked when an Admin removes the member or they leave, and stay refused once they get a role again', async () => {
    const access = accessWith({
      'boss@example.com': 'admin',
      'gone@example.com': 'operator',
      'quit@example.com': 'operator',
    });
    const [boss, gone, quit] = [
      await memberWith('boss@example.com'),
      await memberWith('gone@example.com'),
      await memberWith('quit@example.com'),
    ];
    const removedToken = `edgar_pat_${'R'.repeat(43)}`;
    const leftToken = `edgar_pat_${'L'.repeat(43)}`;
    await tokenOf(gone, removedToken);
    await tokenOf(quit, leftToken);
    const admin = await contextOf('boss@example.com', access, boss);
    const before = [await signIn(removedToken), await signIn(leftToken)];
    await createMemberRemove({ database, access })({ email: 'gone@example.com' }, admin);
    await leave(access, 'quit@example.com', quit);
    for (const email of ['gone@example.com', 'quit@example.com'])
      await createMemberRole({ database, access })({ email, role: 'operator' }, admin);
    expect({
      before,
      after: [await signIn(removedToken), await signIn(leftToken)],
      roles: await rolesNow(access, ['gone@example.com', 'quit@example.com']),
    }).toEqual({
      before: ['accepted', 'accepted'],
      after: ['error_token_invalid', 'error_token_invalid'],
      roles: ['operator', 'operator'],
    });
  });
});
