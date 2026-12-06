import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { memberId, ok, runId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { race } from '@edgar/database/harness';
import { cancelRun } from '../../src/store/cancel';
import { commit } from '../../src/store/guard';
import {
  endedNotice,
  placeRun,
  release,
  runningRun,
  seedCardThread,
  seedProject,
  seedRun,
  seedStep,
  toldOf,
} from '../seed';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';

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

const member = memberId.parse('01890a5d-ac96-774b-bcce-b302099a8057');

describe('cancelRun', () => {
  test('leaves one terminal state and one terminal event when it races a success', async () => {
    const fence = await runningRun(database());
    await race(
      database(),
      async (open, meet) => {
        await meet();
        return commit(open, {
          runId: fence.runId,
          actor: { kind: 'holder', fence },
          release,
          run: { from: 'running', to: 'succeeded' },
          event: { type: 'run_succeeded', data: {} },
        });
      },
      async (open, meet) => {
        await meet();
        return cancelRun(open, fence.runId, { kind: 'member', id: member }, release);
      },
    );
    const run = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const terminal = await database()
      .selectFrom('step_events')
      .select('type')
      .where('run_id', '=', fence.runId)
      .where('type', 'in', ['run_succeeded', 'run_cancelled', 'run_failed'])
      .execute();
    expect(run.status).toBe('succeeded');
    expect(terminal).toEqual([{ type: 'run_succeeded' }]);
  });

  test('returns already_finished for a late cancel', async () => {
    const fence = await runningRun(database());
    await transaction(database(), (open) =>
      commit(open, {
        runId: fence.runId,
        actor: { kind: 'holder', fence },
        release,
        run: { from: 'running', to: 'succeeded' },
        event: { type: 'run_succeeded', data: {} },
      }),
    );
    const late = await transaction(database(), (open) =>
      cancelRun(open, fence.runId, { kind: 'member', id: member }, release),
    );
    expect(late).toEqual(ok({ state: 'already_finished', status: 'succeeded' }));
  });

  test('asks a running run to stop and cancels a pending run at once, bumping its epoch', async () => {
    const fence = await runningRun(database());
    const pending = await seedRun(database(), await seedProject(database()));
    const asked = await transaction(database(), (open) =>
      cancelRun(open, fence.runId, { kind: 'member', id: member }, release),
    );
    const again = await transaction(database(), (open) =>
      cancelRun(open, fence.runId, { kind: 'member', id: member }, release),
    );
    const cancelled = await transaction(database(), (open) =>
      cancelRun(open, pending, { kind: 'member', id: member }, release),
    );
    const row = await database()
      .selectFrom('runs')
      .select(['status', 'epoch'])
      .where('id', '=', pending)
      .executeTakeFirstOrThrow();
    expect([asked, again]).toEqual([ok({ state: 'requested' }), ok({ state: 'requested' })]);
    expect(cancelled).toEqual(ok({ state: 'cancelled' }));
    expect(row).toEqual({ status: 'cancelled', epoch: 1 });
  });

  test('cancels a parked run and clears its park reason', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await placeRun(database(), run, 'parked');
    const result = await transaction(database(), (open) =>
      cancelRun(open, run, { kind: 'member', id: member }, release),
    );
    const row = await database()
      .selectFrom('runs')
      .select(['status', 'park_reason'])
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect(result.ok ? result.value : result.error.code).toEqual({ state: 'cancelled' });
    expect(row).toEqual({ status: 'cancelled', park_reason: null });
  });

  test('refuses an unknown run with error_run_not_found', async () => {
    const result = await transaction(database(), (open) =>
      cancelRun(open, runId.parse(crypto.randomUUID()), { kind: 'member', id: member }, release),
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'error_run_not_found' } });
  });

  test('cancels the step of a waiting run in the same commit', async () => {
    const fence = await runningRun(database());
    const step = await seedStep(database(), {
      run_id: fence.runId,
      name: 'approve',
      kind: 'wait',
      status: 'waiting',
    });
    await database()
      .updateTable('runs')
      .set({
        status: 'waiting',
        waiting_on: 'person',
        wait_signal: 'approve',
        wake_at: new Date(Date.now() + 3_600_000),
      })
      .where('id', '=', fence.runId)
      .execute();
    const cancelled = await transaction(database(), (open) =>
      cancelRun(
        open,
        fence.runId,
        { kind: 'member', id: memberId.parse(crypto.randomUUID()) },
        release,
      ),
    );
    const row = await database()
      .selectFrom('steps')
      .select('status')
      .where('id', '=', step)
      .executeTakeFirstOrThrow();
    expect(cancelled).toEqual(ok({ state: 'cancelled' }));
    expect(row.status).toBe('cancelled');
  });

  test('tells nobody that a member cancelled a waiting run: no card, no thread', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', waiting_on: 'person', wait_signal: 'approve' })
      .where('id', '=', fence.runId)
      .execute();
    const by = { kind: 'member', id: member } as const;
    await transaction(database(), (open) => cancelRun(open, fence.runId, by, release));
    await transaction(database(), (open) => cancelRun(open, fence.runId, by, release));
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [], notices: [] });
  });

  test("tells a waiting run's question thread once that it is no longer needed when a feeder cancelled it", async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await database()
      .updateTable('runs')
      .set({ status: 'waiting', waiting_on: 'person', wait_signal: 'approve' })
      .where('id', '=', fence.runId)
      .execute();
    const by = { kind: 'feeder', id: 'tracker' } as const;
    await transaction(database(), (open) => cancelRun(open, fence.runId, by, release));
    await transaction(database(), (open) => cancelRun(open, fence.runId, by, release));
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [],
      notices: [endedNotice(fence.runId, 'cancelled')],
    });
  });
});
