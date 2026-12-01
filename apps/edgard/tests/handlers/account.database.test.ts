import { localScope } from '@edgar/access';
import { AccessSection } from '@edgar/configuration';
import { routes, type OutputOf } from '@edgar/contracts';
import { defineExtension, memberId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createAccount, createAccountName, createMembers } from '../../src/handlers/account';
import { contextOf, seedProject, seedRun, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const unreachable = unreachableDatabase();

afterAll(async () => {
  await unreachable.destroy();
  await fresh.drop();
});

const wake = new Date(Date.now() + 3_600_000);
const alpha = await seedProject(database, 'alpha');
const beta = await seedProject(database, 'beta');
await seedRun(database, alpha, { status: 'waiting', waiting_on: 'person', wake_at: wake });
await seedRun(database, alpha, { status: 'waiting', waiting_on: 'person', wake_at: wake });
await seedRun(database, alpha, { status: 'waiting', waiting_on: 'signal', wake_at: wake });
await seedRun(database, alpha, {
  status: 'waiting',
  waiting_on: 'signal',
  wait_signal: 'pull.closed',
  wake_at: wake,
});
await seedRun(database, beta, { status: 'waiting', waiting_on: 'person', wake_at: wake });
const stored = await database
  .insertInto('members')
  .values([
    { identity: 'subject-zed', email: 'zed@example.com', display_name: 'Zed' },
    { identity: 'subject-amy', email: 'amy@example.com', display_name: 'Amy' },
    { identity: 'subject-bob', email: 'bob@example.com', display_name: 'Bob' },
    {
      identity: 'subject-old',
      email: 'old@example.com',
      display_name: 'Old',
      archived_at: new Date(Date.now() + 1000),
    },
  ])
  .returning(['id', 'email'])
  .execute();

const access = {
  default_role: 'none',
  grants: [
    { email: 'amy@example.com', role: 'admin' },
    { email: 'bob@example.com', role: 'viewer', project: 'alpha' },
    { email: 'zed@example.com', role: 'viewer', project: 'beta' },
    { email: 'viewer@example.com', role: 'operator', project: 'alpha' },
    { email: 'lone@example.com', role: 'viewer', project: 'gamma' },
  ],
} satisfies Parameters<typeof contextOf>[1];
const parsedAccess = AccessSection.parse(access);
/** A screen as the account route answers it. */
type Screen = OutputOf<'account'>['screens'][number];

const shelf = defineExtension({
  name: 'shelf',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  screens: [
    { id: 'releases', label: 'Releases', icon: 'Rocket01Icon', role: 'admin' },
    { id: 'board', label: 'Board', icon: 'Task01Icon', role: 'viewer' },
  ],
})({}, { id: 'kana' });
const account = createAccount({ database, mounts: [shelf] });
const releases: Screen = {
  mountId: 'kana',
  id: 'releases',
  label: 'Releases',
  icon: 'Rocket01Icon',
  role: 'admin',
};
const board: Screen = {
  mountId: 'kana',
  id: 'board',
  label: 'Board',
  icon: 'Task01Icon',
  role: 'viewer',
};
const members = createMembers({ database, access: parsedAccess });

/**
 * Lists the members an email may see under the shared `[access]` section, checked against the route's schema.
 * @param email The signed-in email.
 * @returns The emails listed, in order.
 */
async function membersSeenBy(email: string) {
  const answer = await members({ limit: 50 }, await contextOf(email, access));
  if (!answer.ok) throw new Error(`the members failed: ${answer.error.code}`);
  return routes.members.output.parse(answer.value).members.map((member) => member.email);
}

/**
 * Reads the account of an email under an `[access]` section, checked against the route's schema.
 * @param email The signed-in email.
 * @param access The raw `[access]` section.
 * @returns The account.
 */
async function accountOf(email: string, access: Parameters<typeof contextOf>[1]) {
  const answer = await account({}, await contextOf(email, access));
  if (!answer.ok) throw new Error(`the account failed: ${answer.error.code}`);
  return routes.account.output.parse(answer.value);
}

describe('account', () => {
  test('counts the person waits and the running runs of visible projects only', async () => {
    expect([
      await accountOf('admin@example.com', { default_role: 'admin' }),
      await accountOf('viewer@example.com', {
        default_role: 'none',
        grants: [{ email: 'viewer@example.com', role: 'operator', project: 'alpha' }],
      }),
    ]).toEqual([
      {
        email: 'admin@example.com',
        name: null,
        role: 'admin',
        waitingOnYou: 4,
        running: 1,
        projects: [
          { name: 'alpha', running: 1 },
          { name: 'beta', running: 0 },
        ],
        screens: [releases, board],
      },
      {
        email: 'viewer@example.com',
        name: null,
        role: 'viewer',
        waitingOnYou: 3,
        running: 1,
        projects: [{ name: 'alpha', running: 1 }],
        screens: [board],
      },
    ]);
  });

  test('answers the workspace grant, and none waiting for a member of no stored project', async () => {
    expect([
      await accountOf('ops@example.com', {
        default_role: 'none',
        grants: [{ email: 'ops@example.com', role: 'operator' }],
      }),
      await accountOf('lone@example.com', {
        default_role: 'none',
        grants: [{ email: 'lone@example.com', role: 'viewer', project: 'gamma' }],
      }),
    ]).toEqual([
      {
        email: 'ops@example.com',
        name: null,
        role: 'operator',
        waitingOnYou: 4,
        running: 1,
        projects: [
          { name: 'alpha', running: 1 },
          { name: 'beta', running: 0 },
        ],
        screens: [board],
      },
      {
        email: 'lone@example.com',
        name: null,
        role: 'viewer',
        waitingOnYou: 0,
        running: 0,
        projects: [],
        screens: [board],
      },
    ]);
  });

  test('counts no person waits for a member who may only read', async () => {
    expect(await accountOf('bob@example.com', access)).toEqual({
      email: 'bob@example.com',
      name: null,
      role: 'viewer',
      waitingOnYou: 0,
      running: 1,
      projects: [{ name: 'alpha', running: 1 }],
      screens: [board],
    });
  });

  test('passes a database failure through', async () => {
    const answer = await createAccount({ database: unreachable })(
      {},
      await contextOf('admin@example.com', { default_role: 'admin' }),
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});

describe('members', () => {
  test('shows an admin every member who is not archived, by email, with their workspace roles', async () => {
    const answer = await members({ limit: 50 }, await contextOf('amy@example.com', access));
    if (!answer.ok) throw new Error(`the members failed: ${answer.error.code}`);
    expect(routes.members.output.parse(answer.value)).toEqual({
      members: [
        { email: 'amy@example.com', role: 'admin', lastSeenAt: null },
        { email: 'bob@example.com', role: 'none', lastSeenAt: null },
        { email: 'zed@example.com', role: 'none', lastSeenAt: null },
      ],
      count: 3,
      nextCursor: null,
    });
  });

  test('answers when each member was last seen, and null for one never seen', async () => {
    const seen = new Date('2026-12-01T13:45:00.123Z');
    await database
      .updateTable('members')
      .set({ last_seen_at: seen })
      .where('email', '=', 'bob@example.com')
      .execute();
    try {
      const answer = await members({ limit: 50 }, await contextOf('amy@example.com', access));
      if (!answer.ok) throw new Error(`the members failed: ${answer.error.code}`);
      expect(
        routes.members.output.parse(answer.value).members.map((member) => member.lastSeenAt),
      ).toEqual([null, '2026-12-01T13:45:00.123Z', null]);
    } finally {
      await database
        .updateTable('members')
        .set({ last_seen_at: null })
        .where('email', '=', 'bob@example.com')
        .execute();
    }
  });

  test('pages the members by email, the second page starting after the first and ending the list', async () => {
    const context = await contextOf('amy@example.com', access);
    const first = await members({ limit: 2 }, context);
    const cursor = first.ok && first.value.nextCursor !== null ? first.value.nextCursor : '';
    const second = await members({ cursor, limit: 2 }, context);
    const shape = (answer: typeof first) =>
      answer.ok
        ? {
            emails: answer.value.members.map((member) => member.email),
            count: answer.value.count,
            more: answer.value.nextCursor !== null,
          }
        : answer;
    expect([shape(first), shape(second)]).toEqual([
      { emails: ['amy@example.com', 'bob@example.com'], count: 3, more: true },
      { emails: ['zed@example.com'], count: 3, more: false },
    ]);
  });

  test('shows anyone else only the members who share a project with them', async () => {
    expect([
      await membersSeenBy('viewer@example.com'),
      await membersSeenBy('zed@example.com'),
      await membersSeenBy('lone@example.com'),
    ]).toEqual([
      ['amy@example.com', 'bob@example.com'],
      ['amy@example.com', 'zed@example.com'],
      [],
    ]);
  });

  test('passes a database failure through', async () => {
    const answer = await createMembers({
      database: unreachable,
      access: parsedAccess,
    })({ limit: 50 }, await contextOf('amy@example.com', access));
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});

const everyone = { default_role: 'viewer' } as const;

/**
 * Finds the id of a member stored for the name tests.
 * @param email Their email.
 * @returns Their id.
 */
function idOf(email: string) {
  return memberId.parse(stored.find((row) => row.email === email)?.id);
}

describe('account name', () => {
  test("sets the caller's name, trimmed, on their own row only, and answers their account", async () => {
    const amy = await contextOf('amy@example.com', everyone, idOf('amy@example.com'));
    const bob = await contextOf('bob@example.com', everyone, idOf('bob@example.com'));
    const input = routes.accountName.input.parse({ name: '  Amy Example ' });
    const answer = await createAccountName({ database })(input, amy);
    const [amyNow, bobNow] = [await account({}, amy), await account({}, bob)];
    expect([
      answer.ok && routes.accountName.output.parse(answer.value).name,
      amyNow.ok && amyNow.value.name,
      bobNow.ok && bobNow.value.name,
    ]).toEqual(['Amy Example', 'Amy Example', null]);
  });

  test('refuses the local socket, which is nobody, and passes a database failure through', async () => {
    const local = { scope: localScope(), signal: new AbortController().signal };
    const amy = await contextOf('amy@example.com', everyone, idOf('amy@example.com'));
    const [refused, failed] = [
      await createAccountName({ database })({ name: 'Local' }, local),
      await createAccountName({ database: unreachable })({ name: 'Amy' }, amy),
    ];
    expect([refused.ok || refused.error.code, failed.ok || failed.error.code]).toEqual([
      'error_account_member_only',
      'error_database_unavailable',
    ]);
  });
});
