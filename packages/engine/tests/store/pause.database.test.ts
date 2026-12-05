import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { memberId, type MemberId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { allowCard, pauseState, pauseWork, resumeWork } from '../../src/store/pause';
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

  test('names the card an open pause lets start by its project and ticket, records who allowed it, and names none once resumed', async () => {
    const project = await seedProject(database());
    const run = await seedRun(database(), project);
    const ticket = `card-${crypto.randomUUID()}`;
    await database().updateTable('runs').set({ ticket }).where('id', '=', run).execute();
    const name = await database()
      .selectFrom('projects')
      .select('name')
      .where('id', '=', project)
      .executeTakeFirstOrThrow();
    const by = await member('Lee');
    await transaction(database(), (open) => pauseWork(open, by, 'Proving a fix'));
    const allowed = await transaction(database(), (open) => allowCard(open, by, run));
    const during = await pauseState(database());
    const audit = await database()
      .selectFrom('audit_log')
      .select(['actor', 'detail'])
      .where('action', '=', 'work.allowed')
      .executeTakeFirstOrThrow();
    await transaction(database(), (open) => resumeWork(open, by));
    const after = await pauseState(database());
    expect(allowed.ok).toBe(true);
    expect(during.allowed).toEqual({ project: name.name, ticket });
    expect(audit).toEqual({ actor: by, detail: { run, ticket } });
    expect(after.allowed).toBeUndefined();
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
