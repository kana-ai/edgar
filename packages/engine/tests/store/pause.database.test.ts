import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { memberId, type MemberId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { allowCard, disallowCard, pauseState, pauseWork, resumeWork } from '../../src/store/pause';
import { seedProject, seedRun } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

/**
 * Adds a member.
 * @param name Their display name.
 * @returns Their id.
 */
async function member(name: string): Promise<MemberId> {
  const row = await database()
    .insertInto('members')
    .values({
      identity: `id-${name}`,
      email: `${name.toLowerCase()}@example.com`,
      display_name: name,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return memberId.parse(row.id);
}

describe('pauses', () => {
  test('queues one paused notice on a pause and one on its resume', async () => {
    await database().deleteFrom('outbox').execute();
    await transaction(database(), (open) => pauseWork(open, null, 'Draining for a deploy'));
    await transaction(database(), (open) => pauseWork(open, null, 'Again'));
    await transaction(database(), (open) => resumeWork(open, null));
    const rows = await database()
      .selectFrom('outbox')
      .select(['dedupe_key', 'payload'])
      .where('dedupe_key', 'like', 'health:%')
      .orderBy('id')
      .execute();
    expect(rows.map((row) => row.payload)).toEqual([
      {
        kind: 'health',
        state: 'paused',
        summary: 'New work is paused: Draining for a deploy. Runs under way carry on.',
      },
      { kind: 'health', state: 'paused', summary: 'New work is resumed.' },
    ]);
    await database().deleteFrom('outbox').execute();
  });

  test('lists every card family an open pause lets start, adds one only once, takes back one or all, records each change, and lists none once resumed', async () => {
    const [home, other] = await Promise.all([seedProject(database()), seedProject(database())]);
    const [first, second, third] = await Promise.all([
      seedRun(database(), home),
      seedRun(database(), other),
      seedRun(database(), home),
    ]);
    const tickets = [
      [first, 'acme-1'],
      [second, 'acme-2'],
      [third, 'acme-3'],
    ] as const;
    for (const [run, ticket] of tickets)
      await database().updateTable('runs').set({ ticket }).where('id', '=', run).execute();
    const names = await database()
      .selectFrom('projects')
      .select(['id', 'name'])
      .where('id', 'in', [home, other])
      .execute();
    const nameOf = (id: string) => names.find((row) => row.id === id)?.name ?? '';
    const by = await member('Lee');
    await transaction(database(), (open) => pauseWork(open, by, 'Proving a fix'));
    const added = [
      await transaction(database(), (open) => allowCard(open, by, first)),
      await transaction(database(), (open) => allowCard(open, by, second)),
      await transaction(database(), (open) => allowCard(open, by, first)),
      await transaction(database(), (open) => allowCard(open, by, third)),
    ];
    const during = await pauseState(database());
    const one = await transaction(database(), (open) => disallowCard(open, by, second));
    const afterOne = await pauseState(database());
    const all = await transaction(database(), (open) => disallowCard(open, by));
    const afterAll = await pauseState(database());
    await transaction(database(), (open) => allowCard(open, by, first));
    await transaction(database(), (open) => resumeWork(open, by));
    const after = await pauseState(database());
    const audit = await database()
      .selectFrom('audit_log')
      .select(['action', 'actor', 'detail'])
      .where('action', 'like', 'work.%allowed')
      .where('actor', '=', by)
      .orderBy('id')
      .execute();
    expect(added.map((result) => result.ok)).toEqual([true, true, true, true]);
    expect(during.allowed).toEqual([
      { project: nameOf(home), ticket: 'acme-1' },
      { project: nameOf(other), ticket: 'acme-2' },
      { project: nameOf(home), ticket: 'acme-3' },
    ]);
    expect([one.ok, all.ok]).toEqual([true, true]);
    expect(afterOne.allowed).toEqual([
      { project: nameOf(home), ticket: 'acme-1' },
      { project: nameOf(home), ticket: 'acme-3' },
    ]);
    expect(afterAll.allowed).toEqual([]);
    expect(after.allowed).toEqual([]);
    expect(audit).toEqual([
      { action: 'work.allowed', actor: by, detail: { run: first, ticket: 'acme-1' } },
      { action: 'work.allowed', actor: by, detail: { run: second, ticket: 'acme-2' } },
      { action: 'work.allowed', actor: by, detail: { run: first, ticket: 'acme-1' } },
      { action: 'work.allowed', actor: by, detail: { run: third, ticket: 'acme-3' } },
      { action: 'work.disallowed', actor: by, detail: { run: second, ticket: 'acme-2' } },
      { action: 'work.disallowed', actor: by, detail: {} },
      { action: 'work.allowed', actor: by, detail: { run: first, ticket: 'acme-1' } },
    ]);
  });

  test("names the server for a pause through the server's own command line", async () => {
    await transaction(database(), (open) => pauseWork(open, null, 'Draining for a deploy'));
    const state = await pauseState(database());
    await transaction(database(), (open) => resumeWork(open, null));
    expect(state.open).toMatchObject({ by: 'the server', reason: 'Draining for a deploy' });
    expect((await pauseState(database())).lately[0]).toMatchObject({ resumedBy: 'the server' });
  });

  test('pause, a second pause, resume and a second resume, with who and why kept', async () => {
    const [ada, lin] = await Promise.all([member('Ada'), member('Lin')]);
    const before = await pauseState(database());
    const project = await seedProject(database());
    await seedRun(database(), project);
    const adopted = await seedRun(database(), project);
    await database().updateTable('runs').set({ epoch: 1 }).where('id', '=', adopted).execute();
    const first = await transaction(database(), (open) => pauseWork(open, ada, 'Deploying'));
    const again = await transaction(database(), (open) => pauseWork(open, lin, 'Also me'));
    const during = await pauseState(database());
    const resumed = await transaction(database(), (open) => resumeWork(open, lin));
    const twice = await transaction(database(), (open) => resumeWork(open, lin));
    const after = await pauseState(database());
    expect(first.ok).toBe(true);
    expect(again).toMatchObject({
      ok: false,
      error: { code: 'error_work_paused', kind: 'conflict' },
    });
    expect(during).toMatchObject({
      open: { by: 'Ada', reason: 'Deploying' },
      waiting: before.waiting + 2,
      running: 0,
    });
    expect(resumed.ok).toBe(true);
    expect(twice).toMatchObject({ ok: false, error: { code: 'error_work_not_paused' } });
    expect(after.open).toBeUndefined();
    expect(after.lately[0]).toMatchObject({ by: 'Ada', reason: 'Deploying', resumedBy: 'Lin' });
  });
});
