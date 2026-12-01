import { afterAll, describe, expect, test } from 'bun:test';
import { ok, runId, type RunId } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { freeSlot, heldLease, leaseSlot, releaseEnded } from '../../src/stacks/leases';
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

describe('leaseSlot', () => {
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
