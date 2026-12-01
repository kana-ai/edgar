import { ok, runId, type RunId } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { deploySignal, pullSignal } from '@edgar/engine';
import { slots, gitPort, type Slots } from '@edgar/runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepSlots, type SweepTally } from '../../src/process/sweep';
import { seedProject, seedRun, type RunColumns } from '../handlers/seed';

const fresh: { current?: FreshDatabase } = {};
const folders: { root: string; project: string } = { root: '', project: '' };
const day = 86_400_000;

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function current(): FreshDatabase {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current;
}

beforeAll(async () => {
  fresh.current = await freshDatabase(4);
  folders.project = await seedProject(fresh.current.database, 'web');
});

afterAll(async () => {
  rmSync(folders.root, { recursive: true, force: true });
  await fresh.current?.drop();
});

beforeEach(() => {
  if (folders.root !== '') rmSync(folders.root, { recursive: true, force: true });
  folders.root = mkdtempSync(join(tmpdir(), 'edgar-sweep-'));
  mkdirSync(join(folders.root, 'slots'));
});

/**
 * The slot service over the test's folders, with real removes.
 * @returns The service.
 */
function service(): Slots {
  return slots(
    { slots: join(folders.root, 'slots'), mirrors: join(folders.root, 'mirrors') },
    gitPort,
  );
}

/**
 * Makes a slot folder, aged by the given number of days.
 * @param name The folder name.
 * @param daysOld How old its mtime is.
 * @returns The folder's path.
 */
function folder(name: string, daysOld = 0): string {
  const path = join(folders.root, 'slots', name);
  mkdirSync(join(path, 'src'), { recursive: true });
  const at = new Date(Date.now() - daysOld * day);
  utimesSync(path, at, at);
  return path;
}

/**
 * Seeds a run in a status and makes its slot folder.
 * @param columns The run's columns.
 * @returns The run id and its slot path.
 */
async function runWithSlot(columns: RunColumns): Promise<{ id: RunId; path: string }> {
  const id = runId.parse(await seedRun(current().database, folders.project, columns));
  return { id, path: folder(id) };
}

/**
 * The columns of a run that finished in a status the given number of days ago.
 * @param status The final status.
 * @param daysAgo How long ago it finished.
 * @returns The columns.
 */
function finished(status: 'succeeded' | 'failed' | 'cancelled', daysAgo: number): RunColumns {
  return {
    status,
    finished_at: new Date(Date.now() - daysAgo * day),
    failure: status === 'failed' ? { code: 'error_test' } : null,
  };
}

/**
 * Runs one sweep pass with a slot_days of two unless given.
 * @param remover The slot service the pass removes through.
 * @param limits How many folders it lists and removes at most.
 * @returns The pass's tally.
 */
async function sweep(
  remover: Pick<Slots, 'remove'> = service(),
  limits = { listed: 1000, removals: 50 },
): Promise<SweepTally> {
  const swept = await sweepSlots(current().database, {
    folder: join(folders.root, 'slots'),
    slots: remover,
    slotDays: async () => ok(2),
    limits,
  });
  if (!swept.ok) throw new Error('the sweep failed', { cause: swept.error });
  return swept.value;
}

describe('sweepSlots', () => {
  test('removes the slot of a succeeded and of a cancelled run, at any age', async () => {
    const succeeded = await runWithSlot(finished('succeeded', 0));
    const cancelled = await runWithSlot(finished('cancelled', 0));
    expect(await sweep()).toEqual({ removed: 2, kept: 0, failed: 0 });
    expect(existsSync(succeeded.path)).toBe(false);
    expect(existsSync(cancelled.path)).toBe(false);
  });

  test('keeps the slot of a failed run until slot_days passed, then removes it', async () => {
    const recent = await runWithSlot(finished('failed', 1));
    const old = await runWithSlot(finished('failed', 3));
    expect(await sweep()).toEqual({ removed: 1, kept: 1, failed: 0 });
    expect(existsSync(recent.path)).toBe(true);
    expect(existsSync(old.path)).toBe(false);
  });

  test('keeps the slot of a run still going or waiting for a person, however old', async () => {
    const live = await Promise.all([
      runWithSlot({ status: 'pending' }),
      runWithSlot({ status: 'running' }),
      runWithSlot({ status: 'waiting', waiting_on: 'time', wake_at: new Date(Date.now() + day) }),
      runWithSlot({ status: 'parked', park_reason: 'crash_budget' }),
    ]);
    for (const run of live) utimesSync(run.path, new Date(0), new Date(0));
    expect(await sweep()).toEqual({ removed: 0, kept: 4, failed: 0 });
    expect(live.every((run) => existsSync(run.path))).toBe(true);
  });

  test('removes the slot of a run that waits only for its merged fix to deploy, and keeps one waiting on a signal for anything else', async () => {
    const deploying = await runWithSlot({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: deploySignal,
      wake_at: new Date(Date.now() + day),
    });
    const other = await runWithSlot({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: pullSignal,
      wake_at: new Date(Date.now() + day),
    });
    expect(await sweep()).toEqual({ removed: 1, kept: 1, failed: 0 });
    expect(existsSync(deploying.path)).toBe(false);
    expect(existsSync(other.path)).toBe(true);
  });

  test('judges a slot its retries reuse by the newest retry: removed once it succeeded, kept while it still runs, however long ago the first attempt failed', async () => {
    const database = current().database;
    const settled = await runWithSlot(finished('failed', 1));
    const between = await seedRun(database, folders.project, {
      ...finished('failed', 1),
      retry_of: settled.id,
      retry_from_stage: 1,
    });
    await seedRun(database, folders.project, {
      ...finished('succeeded', 0),
      retry_of: between,
      retry_from_stage: 1,
    });
    const going = await runWithSlot(finished('failed', 3));
    await seedRun(database, folders.project, {
      status: 'running',
      retry_of: going.id,
      retry_from_stage: 1,
    });
    expect(await sweep()).toEqual({ removed: 1, kept: 1, failed: 0 });
    expect(existsSync(settled.path)).toBe(false);
    expect(existsSync(going.path)).toBe(true);
  });

  test('removes a run-id folder with no run once it is a day old, and keeps a fresh one', async () => {
    const stale = folder(crypto.randomUUID(), 2);
    const young = folder(crypto.randomUUID(), 0);
    expect(await sweep()).toEqual({ removed: 1, kept: 1, failed: 0 });
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(young)).toBe(true);
  });

  test('never removes a folder whose name is not a run id', async () => {
    const young = folder('base-copy', 0);
    const old = folder('kept-by-hand', 5);
    expect(await sweep()).toEqual({ removed: 0, kept: 2, failed: 0 });
    expect(existsSync(young)).toBe(true);
    expect(existsSync(old)).toBe(true);
  });

  test('counts a failed remove and goes on with the next slot', async () => {
    const stuck = await runWithSlot(finished('succeeded', 0));
    const next = await runWithSlot(finished('succeeded', 0));
    const real = service();
    const remover: Pick<Slots, 'remove'> = {
      remove: async (id) => {
        if (id === stuck.id) throw new Error('device busy');
        await real.remove(id);
      },
    };
    expect(await sweep(remover)).toEqual({ removed: 1, kept: 0, failed: 1 });
    expect(existsSync(stuck.path)).toBe(true);
    expect(existsSync(next.path)).toBe(false);
  });

  test('removes at most the bound in one pass and keeps the rest for the next', async () => {
    await runWithSlot(finished('succeeded', 0));
    await runWithSlot(finished('succeeded', 0));
    expect(await sweep(service(), { listed: 1000, removals: 1 })).toEqual({
      removed: 1,
      kept: 1,
      failed: 0,
    });
    expect(await sweep()).toEqual({ removed: 1, kept: 0, failed: 0 });
  });

  test('sweeps nothing when the slots folder does not exist yet', async () => {
    rmSync(join(folders.root, 'slots'), { recursive: true });
    expect(await sweep()).toEqual({ removed: 0, kept: 0, failed: 0 });
  });
});
