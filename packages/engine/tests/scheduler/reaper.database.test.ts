import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { epoch, memberId, ok } from '@edgar/core';
import { transaction } from '@edgar/database';
import { race } from '@edgar/database/harness';
import { sql } from 'kysely';
import { pause } from '../../src/scheduler/wake';
import { reap, reapLease } from '../../src/scheduler/reaper';
import { cancelRun } from '../../src/store/cancel';
import { commit } from '../../src/store/guard';
import { releaseLease, renewLease, type Fence } from '../../src/store/leases';
import {
  endedNotice,
  release,
  runningRun,
  seedCardThread,
  seedProject,
  seedRun,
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

const options = { release, limit: 50, random: () => 0.5 };

/**
 * Makes a run's lease expire.
 * @param fence The holder's fence.
 * @returns Once the lease is in the past.
 */
async function expire(fence: Fence): Promise<void> {
  await database()
    .updateTable('leases')
    .set({ expires_at: sql<Date>`now() - interval '1 second'` })
    .where('subject_id', '=', fence.runId)
    .execute();
}

/**
 * Hands a second run's lease to the first run's worker, as one worker holds both.
 * @param first The run whose worker holds both.
 * @param second The run moved to that worker.
 * @returns Once moved.
 */
async function sameWorker(first: Fence, second: Fence): Promise<void> {
  await database()
    .updateTable('leases')
    .set({ worker_id: first.workerId })
    .where('subject_id', '=', second.runId)
    .execute();
}

/**
 * Reads the state and the crash retries each run spent, in order.
 * @param fences The runs.
 * @returns Each run's status and internal retries.
 */
async function retriesOf(...fences: readonly Fence[]) {
  return Promise.all(
    fences.map((fence) =>
      database()
        .selectFrom('runs')
        .select(['status', 'internal_retries'])
        .where('id', '=', fence.runId)
        .executeTakeFirstOrThrow(),
    ),
  );
}

describe('reapLease', () => {
  test('cancels, and never requeues, a run whose cancel was asked while the reaper looked at it', async () => {
    const fence = await runningRun(database());
    await expire(fence);
    const by = memberId.parse(crypto.randomUUID());
    await race(
      database(),
      async (open, meet) => {
        const asked = await cancelRun(open, fence.runId, { kind: 'member', id: by }, release);
        await meet();
        await pause(300, new AbortController().signal);
        return asked;
      },
      async (open, meet) => {
        await meet();
        return reapLease(open, { subject_id: fence.runId, epoch: fence.epoch }, options);
      },
    );
    const run = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe('cancelled');
  });

  test('lets exactly one of a renewal and a takeover win', async () => {
    const fence = await runningRun(database());
    await expire(fence);
    const [renewal, takeover] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return renewLease(open, fence);
      },
      async (open, meet) => {
        await meet();
        return reapLease(open, { subject_id: fence.runId, epoch: fence.epoch }, options);
      },
    );
    expect([renewal.ok, takeover.ok].filter(Boolean)).toHaveLength(1);
  });

  test("refuses the old holder's commit, renewal and release after a takeover", async () => {
    const fence = await runningRun(database());
    await expire(fence);
    expect(await reap(database(), options)).toMatchObject({ ok: true });
    const late = await transaction(database(), (open) =>
      commit(open, {
        runId: fence.runId,
        actor: { kind: 'holder', fence },
        release,
        run: { from: 'running', to: 'succeeded' },
        event: { type: 'run_succeeded', data: {} },
      }),
    );
    const renewed = await transaction(database(), (open) => renewLease(open, fence));
    const released = await transaction(database(), (open) => releaseLease(open, fence));
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'epoch', 'internal_retries'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(late).toMatchObject({ ok: false, error: { code: 'error_run_moved' } });
    expect(renewed).toMatchObject({ ok: false, error: { code: 'error_lease_lost' } });
    expect(released).toMatchObject({ ok: false, error: { code: 'error_lease_lost' } });
    expect(run).toEqual({
      status: 'pending',
      epoch: epoch.parse(fence.epoch + 1),
      internal_retries: 1,
    });
  });

  test('parks the run with crash_budget once its internal retries are spent', async () => {
    const fence = await runningRun(database());
    await database()
      .updateTable('runs')
      .set({ internal_retries: 2 })
      .where('id', '=', fence.runId)
      .execute();
    await expire(fence);
    const reaped = await transaction(database(), (open) =>
      reapLease(open, { subject_id: fence.runId, epoch: fence.epoch }, options),
    );
    const run = await database()
      .selectFrom('runs')
      .select(['status', 'park_reason'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const lease = await database()
      .selectFrom('leases')
      .select('epoch')
      .where('subject_id', '=', fence.runId)
      .executeTakeFirst();
    expect(reaped).toEqual(ok(undefined));
    expect(run).toEqual({ status: 'parked', park_reason: 'crash_budget' });
    expect(lease).toBeUndefined();
  });

  test('tells the card and the thread once when it parks a run, and a second pass tells nothing more', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await database()
      .updateTable('runs')
      .set({ internal_retries: 2 })
      .where('id', '=', fence.runId)
      .execute();
    await expire(fence);
    await reap(database(), options);
    await reap(database(), options);
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [1],
      notices: [endedNotice(fence.runId, 'failed')],
    });
  });

  test('charges the crash only to the run its dead worker marked crashed', async () => {
    const marked = await runningRun(database());
    const healthy = await runningRun(database());
    await sameWorker(marked, healthy);
    const crashed = await transaction(database(), (open) =>
      commit(open, {
        runId: marked.runId,
        actor: { kind: 'holder', fence: marked },
        release,
        run: { from: 'running' },
        event: { type: 'run_crashed', data: { worker: marked.workerId } },
      }),
    );
    if (!crashed.ok) throw new Error(crashed.error.code);
    await expire(marked);
    await expire(healthy);
    expect(await reap(database(), options)).toMatchObject({ ok: true });
    expect(await retriesOf(marked, healthy)).toEqual([
      { status: 'pending', internal_retries: 1 },
      { status: 'pending', internal_retries: 0 },
    ]);
  });

  test('charges every run of a dead worker that marked none', async () => {
    const first = await runningRun(database());
    const second = await runningRun(database());
    await sameWorker(first, second);
    await expire(first);
    await expire(second);
    expect(await reap(database(), options)).toMatchObject({ ok: true });
    expect(await retriesOf(first, second)).toEqual([
      { status: 'pending', internal_retries: 1 },
      { status: 'pending', internal_retries: 1 },
    ]);
  });

  test('cancels a run whose cancel was requested before its holder died, and tells its thread', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await database()
      .updateTable('runs')
      .set({ cancel_requested_at: sql<Date>`now()` })
      .where('id', '=', fence.runId)
      .execute();
    await expire(fence);
    await transaction(database(), (open) =>
      reapLease(open, { subject_id: fence.runId, epoch: fence.epoch }, options),
    );
    const run = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe('cancelled');
    expect((await toldOf(database(), fence.runId)).notices).toEqual([
      endedNotice(fence.runId, 'cancelled'),
    ]);
  });
});

describe('reap', () => {
  test('cancels a pending run whose cancel was asked while it was held, and tells its thread', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await seedCardThread(database(), run);
    await database()
      .updateTable('runs')
      .set({ cancel_requested_at: sql<Date>`now()` })
      .where('id', '=', run)
      .execute();
    expect(await reap(database(), options)).toMatchObject({ ok: true });
    const row = await database()
      .selectFrom('runs')
      .select('status')
      .where('id', '=', run)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('cancelled');
    expect((await toldOf(database(), run)).notices).toEqual([endedNotice(run, 'cancelled')]);
  });
});
