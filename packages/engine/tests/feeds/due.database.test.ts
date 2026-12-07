import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { asOwner, freshDatabase, race, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { claimChecks, claimSweep, leaseSeconds } from '../../src/feeds/due';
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

const bounds = { limit: 10, seconds: 60, budget: 15 };

/**
 * Moves a run's next check earlier, as time passing would.
 * @param run The run.
 * @param seconds How far.
 * @returns Once moved.
 */
async function passed(run: RunId, seconds: number): Promise<void> {
  await database()
    .updateTable('watch_checks')
    .set({ due_at: sql<Date>`due_at - make_interval(secs => ${seconds})` })
    .where('run_id', '=', run)
    .execute();
}

/**
 * Claims the due runs waiting on a signal in a transaction of its own.
 * @param signal The signal.
 * @returns The claimed run ids.
 */
async function claim(signal: string): Promise<readonly string[]> {
  return database()
    .transaction()
    .execute((open) => claimChecks(open, signal, bounds));
}

/**
 * Waits a while, so another transaction can get as far as it will.
 * @param milliseconds How long.
 * @returns Once the time passed.
 */
async function pause(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Tells whether a statement of this database waits on a row lock, as a claim does on a row another transaction holds.
 * @returns Whether one waits.
 */
async function waitingOnLock(): Promise<boolean> {
  const found = await asOwner(database(), (open) =>
    sql<{ readonly waiting: boolean }>`
      SELECT count(*) > 0 AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(open),
  );
  return found.rows[0]?.waiting === true;
}

describe('claimChecks', () => {
  test('leases a claimed batch for its whole check budget, so a second worker cannot claim it an interval later while it is still being checked', async () => {
    const run = await waitingOn('acme.leased');
    const first = await claim('acme.leased');
    await passed(run, 61);
    const meanwhile = await claim('acme.leased');
    await passed(run, leaseSeconds(bounds) - 61);
    expect([first, meanwhile, await claim('acme.leased')]).toEqual([[run], [], [run]]);
  });

  test('claims no run whose due time another worker pushed forward while this claim waited on its row', async () => {
    const run = await waitingOn('acme.pushed');
    await claim('acme.pushed');
    await passed(run, 3600);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pushed = false;
    const other = database()
      .transaction()
      .execute(async (open) => {
        await open
          .updateTable('watch_checks')
          .set({ due_at: sql<Date>`now() + interval '1 hour'` })
          .where('run_id', '=', run)
          .execute();
        pushed = true;
        await held;
      });
    while (!pushed) await pause(10);
    const claiming = claim('acme.pushed');
    while (!(await waitingOnLock())) await pause(10);
    release();
    await other;
    expect(await claiming).toEqual([]);
  });

  test('two workers claiming at once claim a waiting run once between them', async () => {
    const run = await waitingOn('acme.raced');
    const [first, second] = await race(
      database(),
      async (open, meet) => {
        await meet();
        return ok(await claimChecks(open, 'acme.raced', bounds));
      },
      async (open, meet) => {
        await meet();
        return ok(await claimChecks(open, 'acme.raced', bounds));
      },
    );
    const claimed = [first, second].flatMap((result) => (result.ok ? result.value : ['failed']));
    expect(claimed).toEqual([run]);
  });

  test('claims a run again once its check is due, and never a run waiting on another signal', async () => {
    const run = await waitingOn('acme.due');
    await waitingOn('acme.other');
    const first = await claim('acme.due');
    const early = await claim('acme.due');
    await passed(run, leaseSeconds(bounds));
    expect([first, early, await claim('acme.due')]).toEqual([[run], [], [run]]);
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
