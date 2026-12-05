import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { freshDatabase, race, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { claimChecks, claimSweep } from '../../src/feeds/due';
import { runningRun } from '../seed';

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
 * Seeds a run waiting on a signal.
 * @param signal The signal it waits on.
 * @returns The run id.
 */
async function waitingOn(signal: string): Promise<RunId> {
  const fence = await runningRun(database());
  await database()
    .updateTable('runs')
    .set({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: signal,
      wake_at: sql<Date>`now() + interval '14 days'`,
    })
    .where('id', '=', fence.runId)
    .execute();
  return fence.runId;
}

describe('claimChecks', () => {
  test('two workers claiming at once claim a waiting run once between them', async () => {
    const run = await waitingOn('acme.raced');
    const [first, second] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return ok(await claimChecks(open, 'acme.raced', 10, 60));
      },
      async (open, meet) => {
        await meet();
        return ok(await claimChecks(open, 'acme.raced', 10, 60));
      },
    );
    const claimed = [first, second].flatMap((result) => (result.ok ? result.value : ['failed']));
    expect(claimed).toEqual([run]);
  });

  test('claims a run again once its check is due, and never a run waiting on another signal', async () => {
    const run = await waitingOn('acme.due');
    await waitingOn('acme.other');
    const claim = () =>
      database()
        .transaction()
        .execute((open) => claimChecks(open, 'acme.due', 10, 60));
    const first = await claim();
    const early = await claim();
    await database()
      .updateTable('watch_checks')
      .set({ due_at: sql<Date>`now() - interval '1 second'` })
      .where('run_id', '=', run)
      .execute();
    expect([first, early, await claim()]).toEqual([[run], [], [run]]);
  });
});

describe('claimSweep', () => {
  test('lets one worker run a sweep per interval, and again once it is due', async () => {
    const first = await claimSweep(database(), 'acme_sweep', 60);
    const second = await claimSweep(database(), 'acme_sweep', 60);
    await database()
      .updateTable('watch_sweeps')
      .set({ due_at: sql<Date>`now() - interval '1 second'` })
      .where('name', '=', 'acme_sweep')
      .execute();
    const third = await claimSweep(database(), 'acme_sweep', 60);
    expect([first, second, third]).toEqual([ok(true), ok(false), ok(true)]);
  });
});
