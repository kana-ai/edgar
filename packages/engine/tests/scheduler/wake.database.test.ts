import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, runId } from '@edgar/core';
import { z } from 'zod';
import { defineWaitStep, defineWorkflow, type Workflow } from '../../src/steps/define';
import { transaction } from '@edgar/database';
import { sql } from 'kysely';
import { notifyWake, openWaker, wakeDue } from '../../src/scheduler/wake';
import { release, runningRun, seedCardThread, seedStep, toldOf } from '../seed';
import { asOwner, freshDatabase, type FreshDatabase } from '@edgar/database/harness';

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
 * Puts a running run into a wait that is already due, with its waiting step.
 * @param wait What the run waits on.
 * @returns The run and step ids.
 */
async function dueWait(
  wait: 'person' | 'signal' | 'time',
): Promise<{ readonly runId: string; readonly stepId: string }> {
  const fence = await runningRun(database());
  const stepId = await seedStep(database(), {
    run_id: fence.runId,
    name: 'wait',
    kind: 'wait',
    status: 'waiting',
  });
  await database()
    .updateTable('runs')
    .set({ status: 'waiting', waiting_on: wait, wake_at: sql<Date>`now() - interval '1 second'` })
    .where('id', '=', fence.runId)
    .execute();
  await database().deleteFrom('leases').where('subject_id', '=', fence.runId).execute();
  return { runId: fence.runId, stepId };
}

/**
 * The test runs' workflow, whose one step is a person wait that closes at its limit.
 * @returns The workflow.
 */
function closing(): Workflow {
  const defined = defineWorkflow({
    name: 'test.flow',
    steps: [
      defineWaitStep({
        name: 'wait',
        stage: 0,
        kind: 'wait',
        on: 'person',
        timeoutSeconds: 60,
        closes: true,
        input: z.unknown(),
        output: z.unknown(),
      }),
    ],
  });
  if (!defined.ok) throw new Error('the closing workflow is invalid');
  return defined.value;
}

describe('wakeDue', () => {
  test('sends a due person wait that closes at its limit back to the queue, its step done with no answer and its deadline window granted again', async () => {
    const person = await dueWait('person');
    const tally = await wakeDue(database(), release, 100, undefined, [closing()]);
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'failure', 'deadline_seconds'])
      .select(sql<boolean>`deadline_at > now()`.as('ahead'))
      .where('id', '=', person.runId)
      .executeTakeFirstOrThrow();
    const step = await database()
      .selectFrom('steps')
      .select(['status', 'output'])
      .where('id', '=', person.stepId)
      .executeTakeFirstOrThrow();
    expect(tally.ok && tally.value.woken).toBeGreaterThanOrEqual(1);
    expect(run).toMatchObject({ status: 'pending', failure: null, ahead: true });
    expect(run.deadline_seconds).toBeGreaterThan(0);
    expect(step).toEqual({ status: 'succeeded', output: null });
    expect(await toldOf(database(), runId.parse(person.runId))).toEqual({
      comments: [],
      notices: [],
    });
  });

  test('sends a due time wait back to the queue with its step done, and fails a person wait past its limit', async () => {
    const time = await dueWait('time');
    const person = await dueWait('person');
    const tally = await wakeDue(database(), release, 100);
    const runs = await database()
      .selectFrom('runs')
      .select(['id', 'status', 'failure'])
      .where('id', 'in', [time.runId, person.runId])
      .execute();
    const steps = await database()
      .selectFrom('steps')
      .select(['id', 'status'])
      .where('id', 'in', [time.stepId, person.stepId])
      .execute();
    expect(tally.ok && tally.value.woken).toBeGreaterThanOrEqual(1);
    expect(tally.ok && tally.value.timedOut).toBeGreaterThanOrEqual(1);
    expect(runs.find((run) => run.id === time.runId)?.status).toBe('pending');
    expect(runs.find((run) => run.id === person.runId)).toMatchObject({
      status: 'failed',
      failure: { code: 'error_wait_timed_out' },
    });
    expect(steps.find((step) => step.id === time.stepId)?.status).toBe('succeeded');
    expect(steps.find((step) => step.id === person.stepId)?.status).toBe('failed');
  });

  test('tells the card once, and no thread, that a person wait ran out of time, and a second pass tells nothing more', async () => {
    const person = await dueWait('person');
    const run = runId.parse(person.runId);
    await seedCardThread(database(), run);
    await wakeDue(database(), release, 100);
    await wakeDue(database(), release, 100);
    expect(await toldOf(database(), run)).toEqual({ comments: [1], notices: [] });
  });
});

describe('openWaker', () => {
  test('wakes at once on a notification, long before the fallback', async () => {
    const opened = await openWaker(fresh.current?.applicationURL ?? fail(), 60_000);
    const waker = opened.ok ? opened.value : fail();
    const woken = waker.next(new AbortController().signal);
    await transaction(database(), async (open) => {
      await notifyWake(open);
      return ok(undefined);
    });
    await woken;
    await waker.close();
    expect(opened.ok).toBe(true);
  });

  test('listens again after its connection is lost, and wakes on the next notification', async () => {
    const opened = await openWaker(fresh.current?.applicationURL ?? fail(), 60_000);
    const waker = opened.ok ? opened.value : fail();
    const before = await listeners();
    await asOwner(database(), (open) =>
      sql`SELECT pg_terminate_backend(pid) FROM unnest(${before}::int[]) AS pid`.execute(open),
    );
    const deadline = Date.now() + 5_000;
    const after = { pids: await listeners() };
    while (after.pids.every((pid) => before.includes(pid)) && Date.now() < deadline) {
      await Bun.sleep(100);
      after.pids = await listeners();
    }
    await waker.next(new AbortController().signal);
    const woken = waker.next(new AbortController().signal).then(() => 'notified');
    await transaction(database(), async (open) => {
      await notifyWake(open);
      return ok(undefined);
    });
    const outcome = await Promise.race([woken, Bun.sleep(3_000).then(() => 'fallback')]);
    await waker.close();
    expect(after.pids.filter((pid) => !before.includes(pid))).toHaveLength(1);
    expect(outcome).toBe('notified');
  });
});

/**
 * The backends listening on the wake channel in the test database.
 * @returns Their process ids.
 */
async function listeners(): Promise<number[]> {
  const rows = await asOwner(database(), (open) =>
    sql<{ pid: number }>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND query = 'LISTEN edgar_wake'`.execute(open),
  );
  return rows.rows.map((row) => row.pid);
}

/**
 * Stops a test whose setup is broken.
 * @returns Never.
 */
function fail(): never {
  throw new Error('the waker could not be opened');
}
