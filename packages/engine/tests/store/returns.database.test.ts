import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { commit } from '../../src/store/guard';
import type { Fence } from '../../src/store/leases';
import { returnRun } from '../../src/store/returns';
import { release, runningRun, seedStep } from '../seed';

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
 * Seeds a running run that went through stage 0 and has an open step in stage 1.
 * @returns The holder's fence.
 */
async function throughStages(): Promise<Fence> {
  const fence = await runningRun(database());
  const base = { run_id: fence.runId, kind: 'local' } as const;
  const done = { status: 'succeeded', started_at: new Date(), finished_at: new Date() } as const;
  await seedStep(database(), { ...base, name: 'plan', ...done });
  await database()
    .insertInto('steps')
    .values({ ...base, name: 'review', seq: 1, stage: 1, display: 'tool', max_attempts: 3 })
    .execute();
  return fence;
}

/**
 * Moves a running run to a stop as its holder.
 * @param fence The holder's fence.
 * @param to Parked, or waiting on a person.
 * @returns Once moved.
 */
async function stop(fence: Fence, to: 'parked' | 'waiting'): Promise<void> {
  const asking = {
    waiting_on: 'person',
    wait_signal: 'review',
    wake_at: sql<Date>`now()`,
  } as const;
  const set = to === 'parked' ? { park_reason: 'crash_budget' } : asking;
  const moved = await transaction(database(), (open) =>
    commit(open, {
      runId: fence.runId,
      actor: { kind: 'holder', fence },
      release,
      run: { from: 'running', to, set },
      event: { type: to === 'parked' ? 'run_parked' : 'run_waiting', data: {} },
    }),
  );
  if (!moved.ok) throw new Error('stopping the run failed', { cause: moved.error });
}

/**
 * Sends a run back to a stage as a member.
 * @param run The run.
 * @param toStage The zero-based stage.
 * @returns The engine's result.
 */
async function sendBack(run: RunId, toStage: number) {
  return transaction(database(), (open) =>
    returnRun(open, { runId: run, toStage, by: 'member-1', release }),
  );
}

/**
 * Reads the run and its steps after a return.
 * @param run The run.
 * @returns The facts a return changes.
 */
async function after(run: RunId) {
  const row = await database()
    .selectFrom('runs')
    .select(['status', 'park_reason', 'waiting_on', 'deadline_seconds'])
    .where('id', '=', run)
    .executeTakeFirstOrThrow();
  const steps = await database()
    .selectFrom('steps')
    .select(['name', 'status', 'jump_to'])
    .where('run_id', '=', run)
    .orderBy('seq')
    .execute();
  return { ...row, steps };
}

describe('returnRun', () => {
  test('sends a parked run back to the first step of a stage, through the queue', async () => {
    const fence = await throughStages();
    await stop(fence, 'parked');
    expect(await sendBack(fence.runId, 0)).toEqual(ok(undefined));
    expect(await after(fence.runId)).toEqual({
      status: 'pending',
      park_reason: null,
      waiting_on: null,
      deadline_seconds: null,
      steps: [
        { name: 'plan', status: 'succeeded', jump_to: null },
        { name: 'review', status: 'cancelled', jump_to: 'plan' },
      ],
    });
  });

  test('sends back a run waiting on a person and grants its deadline window again', async () => {
    const fence = await throughStages();
    await stop(fence, 'waiting');
    expect(await sendBack(fence.runId, 1)).toEqual(ok(undefined));
    expect(await after(fence.runId)).toMatchObject({
      status: 'pending',
      waiting_on: null,
      deadline_seconds: 3600,
      steps: [{ status: 'succeeded' }, { status: 'cancelled', jump_to: 'review' }],
    });
  });

  test('grants the same window when the deadline of the run was set a little after it was created', async () => {
    const fence = await throughStages();
    await database()
      .updateTable('runs')
      .set({ deadline_at: sql<Date>`created_at + interval '3600.3 seconds'` })
      .where('id', '=', fence.runId)
      .execute();
    await stop(fence, 'waiting');
    expect(await sendBack(fence.runId, 1)).toEqual(ok(undefined));
    expect((await after(fence.runId)).deadline_seconds).toBe(3600);
  });

  test('refuses a running run and a stage the run never reached, changing nothing', async () => {
    const running = await throughStages();
    const parked = await throughStages();
    await stop(parked, 'parked');
    const refused = [await sendBack(running.runId, 0), await sendBack(parked.runId, 4)];
    expect(refused.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_run_not_parked',
      'error_run_stage_unreached',
    ]);
    expect((await after(parked.runId)).status).toBe('parked');
  });
});
