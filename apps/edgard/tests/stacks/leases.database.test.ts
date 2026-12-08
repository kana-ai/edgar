import { afterAll, describe, expect, test } from 'bun:test';
import { ok, runId, type RunId } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import type { RunColumns } from '../handlers/seed';
import { freeSlot, heldLease, leaseSlot, releaseEnded, releaseIdle } from '../../src/stacks/leases';
import { seedProject, seedRun } from '../handlers/seed';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

const project = await seedProject(fresh.database, 'web');

/**
 * Seeds a run of the project.
 * @returns The run's id.
 */
async function newRun(): Promise<RunId> {
  return runId.parse(await seedRun(fresh.database, project));
}

const at = new Date('2026-01-01T10:00:00Z');
const failedRun = {
  status: 'failed',
  started_at: at,
  finished_at: at,
  failure: { code: 'error_test' },
} as const;

/**
 * Seeds a run of the project with the given columns.
 * @param columns The columns that differ from a pending run.
 * @returns The run's id.
 */
async function runWith(columns: RunColumns): Promise<RunId> {
  return runId.parse(await seedRun(fresh.database, project, columns));
}

/**
 * Marks a run as ended with the given status.
 * @param run The run.
 * @param status How it ended.
 * @returns Nothing.
 */
async function ended(run: RunId, status: 'succeeded' | 'failed'): Promise<void> {
  await fresh.database
    .updateTable('runs')
    .set({
      status,
      started_at: at,
      finished_at: at,
      failure: status === 'failed' ? { code: 'error_test' } : null,
    })
    .where('id', '=', run)
    .execute();
}

describe('leaseSlot', () => {
  test('keeps the slot of a failed run while a retry of it still works in its checkout, and hands it on once the retry ends', async () => {
    const first = await runWith(failedRun);
    expect(await leaseSlot(fresh.database, { project: 'retried', run: first, pool: 1 })).toEqual(
      ok(1),
    );
    const retry = await runWith({
      status: 'running',
      started_at: at,
      retry_of: first,
      retry_from_stage: 4,
    });
    const other = await newRun();
    expect(await leaseSlot(fresh.database, { project: 'retried', run: other, pool: 1 })).toEqual(
      ok(undefined),
    );
    expect(await heldLease(fresh.database, first)).toEqual(ok({ project: 'retried', slot: 1 }));
    await ended(retry, 'succeeded');
    expect(await leaseSlot(fresh.database, { project: 'retried', run: other, pool: 1 })).toEqual(
      ok(1),
    );
  });

  test('leases the lowest free slot to each run, and none once the pool is full', async () => {
    const [first, second, third] = [await newRun(), await newRun(), await newRun()];
    expect(await leaseSlot(fresh.database, { project: 'full', run: first, pool: 2 })).toEqual(
      ok(1),
    );
    expect(await leaseSlot(fresh.database, { project: 'full', run: second, pool: 2 })).toEqual(
      ok(2),
    );
    expect(await leaseSlot(fresh.database, { project: 'full', run: third, pool: 2 })).toEqual(
      ok(undefined),
    );
    expect(await heldLease(fresh.database, third)).toEqual(ok(undefined));
  });

  test('never leases one slot twice, however many runs ask at once', async () => {
    const runs = await Promise.all(Array.from({ length: 6 }, newRun));
    const leased = await Promise.all(
      runs.map((run) => leaseSlot(fresh.database, { project: 'race', run, pool: 3 })),
    );
    const slots = leased.flatMap((each) =>
      each.ok && each.value !== undefined ? [each.value] : [],
    );
    expect(slots.toSorted((left, right) => left - right)).toEqual([1, 2, 3]);
    expect(leased.filter((each) => each.ok && each.value === undefined)).toHaveLength(3);
  });

  test("hands a run its stored slot again, as after a worker's restart, without taking another", async () => {
    const [run, other] = [await newRun(), await newRun()];
    expect(await leaseSlot(fresh.database, { project: 'kept', run, pool: 2 })).toEqual(ok(1));
    expect(await leaseSlot(fresh.database, { project: 'kept', run, pool: 2 })).toEqual(ok(1));
    expect(await heldLease(fresh.database, run)).toEqual(ok({ project: 'kept', slot: 1 }));
    expect(await leaseSlot(fresh.database, { project: 'kept', run: other, pool: 2 })).toEqual(
      ok(2),
    );
  });

  test('hands the slot of a run that ended without freeing it, as when its worker restarted, to the next run', async () => {
    const at = new Date('2026-01-01T10:00:00Z');
    const ended = runId.parse(
      await seedRun(fresh.database, project, {
        status: 'failed',
        started_at: at,
        finished_at: at,
        failure: { code: 'error_test' },
      }),
    );
    const next = await newRun();
    expect(await leaseSlot(fresh.database, { project: 'ended', run: ended, pool: 1 })).toEqual(
      ok(1),
    );
    expect(await leaseSlot(fresh.database, { project: 'ended', run: next, pool: 1 })).toEqual(
      ok(1),
    );
    expect(await heldLease(fresh.database, ended)).toEqual(ok(undefined));
  });

  test('gives a freed slot to the next run, and frees nothing for a run with no lease', async () => {
    const [run, next] = [await newRun(), await newRun()];
    expect(await leaseSlot(fresh.database, { project: 'freed', run, pool: 1 })).toEqual(ok(1));
    expect(await leaseSlot(fresh.database, { project: 'freed', run: next, pool: 1 })).toEqual(
      ok(undefined),
    );
    expect(await freeSlot(fresh.database, run)).toEqual(ok(undefined));
    expect(await freeSlot(fresh.database, run)).toEqual(ok(undefined));
    expect(await leaseSlot(fresh.database, { project: 'freed', run: next, pool: 1 })).toEqual(
      ok(1),
    );
  });

  test("keeps each project's pool apart", async () => {
    const [web, api] = [await newRun(), await newRun()];
    expect(await leaseSlot(fresh.database, { project: 'apart-web', run: web, pool: 1 })).toEqual(
      ok(1),
    );
    expect(await leaseSlot(fresh.database, { project: 'apart-api', run: api, pool: 1 })).toEqual(
      ok(1),
    );
  });
});

describe('releaseEnded', () => {
  test('leaves up the stack of a failed run while a retry of it still goes, and releases it once the retry ends', async () => {
    const first = await runWith(failedRun);
    await leaseSlot(fresh.database, { project: 'chain', run: first, pool: 1 });
    const retry = await runWith({
      status: 'running',
      started_at: at,
      retry_of: first,
      retry_from_stage: 4,
    });
    const released: RunId[] = [];
    const release = async (run: RunId): Promise<void> => {
      released.push(run);
    };
    await releaseEnded(fresh.database, release);
    expect(released).not.toContain(first);
    await ended(retry, 'failed');
    await releaseEnded(fresh.database, release);
    expect(released).toContain(first);
    expect(await freeSlot(fresh.database, first)).toEqual(ok(undefined));
  });

  test("releases the stack of each run that ended, as when its worker restarted before it could, and leaves a running run's stack up", async () => {
    const at = new Date('2026-01-01T10:00:00Z');
    const ended = runId.parse(
      await seedRun(fresh.database, project, {
        status: 'failed',
        started_at: at,
        finished_at: at,
        failure: { code: 'error_test' },
      }),
    );
    const going = await newRun();
    await leaseSlot(fresh.database, { project: 'release', run: going, pool: 2 });
    await leaseSlot(fresh.database, { project: 'release', run: ended, pool: 2 });
    const released: RunId[] = [];
    const release = async (run: RunId): Promise<void> => {
      released.push(run);
    };
    expect(await releaseEnded(fresh.database, release)).toEqual(ok(1));
    expect(released).toEqual([ended]);
  });
});

/**
 * Seeds a run that waits on a person, with one agent step that ended the given minutes ago, or none.
 * @param minutes How long ago its agent step ended, or undefined for a run that ran none.
 * @returns The run's id.
 */
async function waitingSince(minutes: number | undefined): Promise<RunId> {
  const run = await runWith({ status: 'running', started_at: at });
  if (minutes !== undefined) {
    const finished = new Date(Date.now() - minutes * 60_000);
    await fresh.database
      .insertInto('steps')
      .values({
        run_id: run,
        name: 'implement',
        seq: 1,
        iteration: 0,
        stage: 0,
        kind: 'agent',
        display: 'model',
        status: 'succeeded',
        max_attempts: 3,
        input: jsonb({}),
        started_at: finished,
        finished_at: finished,
      })
      .execute();
  }
  await fresh.database
    .updateTable('runs')
    .set({ status: 'waiting', waiting_on: 'person' })
    .where('id', '=', run)
    .execute();
  return run;
}

describe('releaseIdle', () => {
  test('releases the stack of a run that waits and has run no agent step for an hour, and leaves up a run that ran one lately or still runs', async () => {
    const idle = await waitingSince(120);
    const neverRan = await waitingSince(undefined);
    const lately = await waitingSince(10);
    const going = await runWith({ status: 'running', started_at: at });
    for (const run of [idle, neverRan, lately, going])
      await leaseSlot(fresh.database, { project: 'idle', run, pool: 4 });
    const released: RunId[] = [];
    const release = async (run: RunId): Promise<void> => {
      released.push(run);
    };
    expect(await releaseIdle(fresh.database, release)).toEqual(ok(2));
    expect([...released].sort()).toEqual([idle, neverRan].sort());
  });
});
