import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { epoch, runId, stepId, type RunId, type StepId } from '@edgar/core';
import { race, freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { transaction } from '@edgar/database';
import { append, commit, type Actor, type Intent } from '../../src/store/guard';
import { newLeaseToken, type Fence } from '../../src/store/leases';
import { claimRun, release, seedProject, seedRun } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

/**
 * Seeds a run and claims it.
 * @returns The holder's fence.
 */
async function claimedRun(): Promise<Fence> {
  return claimRun(database(), await seedRun(database(), await seedProject(database())));
}

/**
 * The intent that starts a claimed run.
 * @param actor Who starts it.
 * @param run The run.
 * @returns The claimed to running intent.
 */
function start(actor: Actor, run: RunId): Intent<'claimed'> {
  return {
    runId: run,
    actor,
    release,
    run: { from: 'claimed', to: 'running' },
    event: { type: 'run_started', data: {} },
  };
}

/**
 * Brands a step id read back from an insert.
 * @param value The uuid.
 * @returns The step id.
 */
function stepIdOf(value: string): StepId {
  return stepId.parse(value);
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

describe('commit', () => {
  test('lets one of two holders at the same epoch win and refuses the other with error_run_moved', async () => {
    const fence = await claimedRun();
    const [first, second] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return commit(open, start({ kind: 'holder', fence }, fence.runId));
      },
      async (open, meet) => {
        await meet();
        return commit(open, start({ kind: 'holder', fence }, fence.runId));
      },
    );
    const codes = [first, second]
      .map((result) => (result.ok ? 'ok' : result.error.code))
      .toSorted();
    expect(codes).toEqual(['error_run_moved', 'ok']);
  });

  test('refuses a wrong token at the right epoch with error_run_moved', async () => {
    const fence = await claimedRun();
    const forged = { ...fence, token: newLeaseToken() };
    const result = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence: forged }, fence.runId)),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
  });

  test('refuses a missing run with error_run_not_found', async () => {
    const fence = await claimedRun();
    const missing = runId.parse(crypto.randomUUID());
    const result = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence }, missing)),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_not_found' } });
  });

  test('writes the event at n equal to the run event count in the same transaction', async () => {
    const fence = await claimedRun();
    const result = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence }, fence.runId)),
    );
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'event_count'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const events = await database()
      .selectFrom('step_events')
      .select(['n', 'type'])
      .where('run_id', '=', fence.runId)
      .orderBy('n')
      .execute();
    expect(result).toEqual({ ok: true, value: { epoch: fence.epoch, n: 3 } });
    expect(run).toEqual({ status: 'running', event_count: 3 });
    expect(events).toEqual([
      { n: 1, type: 'run_created' },
      { n: 2, type: 'run_claimed' },
      { n: 3, type: 'run_started' },
    ]);
  });

  test('bumps the epoch for an engine actor, which fences the old holder out', async () => {
    const fence = await claimedRun();
    const engine: Actor = { kind: 'engine', id: 'reaper', epoch: fence.epoch };
    const requeued = await transaction(database(), (open) =>
      commit(open, {
        runId: fence.runId,
        actor: engine,
        release,
        run: { from: 'claimed', to: 'pending' },
        event: { type: 'run_requeued', data: {} },
      }),
    );
    const late = await transaction(database(), (open) =>
      commit(open, start({ kind: 'holder', fence }, fence.runId)),
    );
    expect(requeued).toMatchObject({ ok: true, value: { epoch: epoch.parse(fence.epoch + 1) } });
    expect(late).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
  });

  test('rolls back the run move when the step is not in the expected state', async () => {
    const fence = await claimedRun();
    const step = await database()
      .insertInto('steps')
      .values({
        run_id: fence.runId,
        name: 'prepare',
        seq: 0,
        stage: 0,
        kind: 'local',
        display: 'hidden',
        max_attempts: 1,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const result = await transaction(database(), (open) =>
      commit(open, {
        ...start({ kind: 'holder', fence }, fence.runId),
        step: { id: stepIdOf(step.id), from: 'running', to: 'succeeded' },
      }),
    );
    const run = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
    expect(run.status).toBe('claimed');
  });
});

describe('append', () => {
  test('adds a journal line without changing the state or the epoch', async () => {
    const fence = await claimedRun();
    const result = await transaction(database(), (open) =>
      append(open, {
        runId: fence.runId,
        actor: { kind: 'member', id: 'someone' },
        release,
        event: { type: 'run_cancel_requested', data: {} },
      }),
    );
    expect(result).toEqual({ ok: true, value: { epoch: fence.epoch, n: 3 } });
  });
});
