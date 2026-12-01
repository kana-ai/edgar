import { jsonb } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { seedProject, seedRun, seedStep, unreachableDatabase } from '../handlers/seed';
import { watchReminders, type ReminderPlan } from '../../src/process/reminders';

const fresh: { current?: FreshDatabase } = {};
const unreachable = unreachableDatabase();
const plan: ReminderPlan = { firstAfter: 60, every: 240, quiet: undefined, zone: 'UTC' };
const since = new Date('2026-12-01T08:00:00Z');

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function current(): FreshDatabase {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current;
}

/**
 * The time some minutes after the run started waiting.
 * @param minutes The minutes.
 * @returns The time.
 */
function after(minutes: number): Date {
  return new Date(since.getTime() + minutes * 60_000);
}

/**
 * Inserts a run that a person started and that waits on them in a wait step since `since`, with the question it asks.
 * @param name The person's identity and the project's slug.
 * @returns The run, the wait step and the person.
 */
async function waitingRun(
  name: string,
): Promise<{ readonly run: string; readonly step: string; readonly member: string }> {
  const { database } = current();
  const member = await database
    .insertInto('members')
    .values({ identity: name, email: `${name}@example.com`, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  const project = await seedProject(database, name);
  const run = await seedRun(database, project, {
    title: 'Fix the login page',
    ticket: 'WEB-1',
    requested_by: member.id,
    status: 'waiting',
    waiting_on: 'person',
  });
  const step = await seedStep(database, run, {
    name: 'approve',
    seq: 1,
    stage: 0,
    kind: 'wait',
    status: 'waiting',
  });
  await database
    .insertInto('step_events')
    .values({
      run_id: run,
      n: 1,
      step_id: step,
      epoch: 1,
      type: 'run_waiting',
      actor_kind: 'worker',
      actor_id: 'worker',
      release: 'release',
      data: jsonb({ on: 'person' }),
      at: since,
    })
    .execute();
  await database
    .insertInto('questions')
    .values({ run_id: run, wait_step: 'approve', prompt: 'Merge the fix?', options: jsonb([]) })
    .execute();
  return { run, step, member: member.id };
}

/**
 * Reads the reminders queued for a run.
 * @param run The run.
 * @returns Each row's subscriber, dedupe key and notice, by key.
 */
async function remindersOf(run: string) {
  return current()
    .database.selectFrom('outbox')
    .select(['subscriber', 'dedupe_key', 'payload'])
    .where('run_id', '=', run)
    .where('dedupe_key', 'like', 'remind:%')
    .orderBy('dedupe_key')
    .execute();
}

beforeAll(async () => {
  fresh.current = await freshDatabase(2);
});

afterAll(async () => {
  await unreachable.destroy();
  await fresh.current?.drop();
});

describe('watchReminders', () => {
  test('queues the latest reminder due once, however many passes see it, on the channels the person chose', async () => {
    const { database } = current();
    const { run, step, member } = await waitingRun('ada');
    const early = await watchReminders(database, plan, after(59));
    const first = await watchReminders(database, plan, after(300));
    const again = await watchReminders(database, plan, after(301));
    expect([early, first, again]).toEqual([
      { ok: true, value: { checked: 0 } },
      { ok: true, value: { checked: 1 } },
      { ok: true, value: { checked: 0 } },
    ]);
    expect(await remindersOf(run)).toEqual([
      {
        subscriber: `person:${member}:slack`,
        dedupe_key: `remind:${run}:${step}:2`,
        payload: {
          kind: 'question',
          card: { id: 'WEB-1', title: 'Fix the login page' },
          question: 'Merge the fix?',
        },
      },
    ]);
  });

  test('counts a wait from when it began, however often the run woke while it waited', async () => {
    const { database } = current();
    const { run, step } = await waitingRun('cy');
    await database
      .insertInto('step_events')
      .values({
        run_id: run,
        n: 2,
        step_id: step,
        epoch: 1,
        type: 'run_waiting',
        actor_kind: 'worker',
        actor_id: 'worker',
        release: 'release',
        data: jsonb({ on: 'person' }),
        at: after(200),
      })
      .execute();
    expect(await watchReminders(database, plan, after(300))).toEqual({
      ok: true,
      value: { checked: 1 },
    });
    expect((await remindersOf(run)).map((row) => row.dedupe_key)).toEqual([
      `remind:${run}:${step}:2`,
    ]);
  });

  test('stops once the run no longer waits', async () => {
    const { database } = current();
    const { run } = await waitingRun('bo');
    await database
      .updateTable('runs')
      .set({ status: 'pending', waiting_on: null })
      .where('id', '=', run)
      .execute();
    expect(await watchReminders(database, plan, after(300))).toEqual({
      ok: true,
      value: { checked: 0 },
    });
    expect(await remindersOf(run)).toEqual([]);
  });

  test('returns the failure of a database it cannot read', async () => {
    const watched = await watchReminders(unreachable, plan, after(300));
    expect(watched.ok ? undefined : watched.error.code).toBe('error_database_unavailable');
  });
});
