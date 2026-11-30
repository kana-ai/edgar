import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { err, ok, type ProviderError, type Schedule } from '@edgar/core';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { setTimeout as sleep } from 'node:timers/promises';
import { runSchedules, type ScheduleOptions } from '../../src/schedule/run';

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
 * A provider failure with the given code.
 * @param code The failure's code.
 * @returns The failure.
 */
function failure(code: ProviderError['code']): ProviderError {
  return {
    code,
    kind: 'unavailable',
    message: 'nothing answered',
    fix: 'try again',
    retry: 'temporary',
    progress: 'sent_without_answer',
    provider: 'test',
    operation: 'schedule.run',
    vendorCode: undefined,
    target: undefined,
    cause: undefined,
  };
}

/**
 * A schedule every ten minutes that counts its runs and answers what it is told.
 * @param answer What each run answers.
 * @returns The schedule and the count of its runs.
 */
function counted(answer: Awaited<ReturnType<Schedule['run']>> = ok(undefined)) {
  const runs = { count: 0 };
  const schedule: Schedule = {
    everyMinutes: 10,
    run: async () => {
      runs.count += 1;
      await sleep(50);
      return answer;
    },
  };
  return { schedule, runs };
}

/**
 * The options of a pass over the schedules given.
 * @param schedules The schedules by mount id.
 * @returns The options.
 */
function optionsOf(schedules: ReadonlyMap<string, Schedule>): ScheduleOptions {
  return { schedules, signal: new AbortController().signal, log: () => undefined };
}

/**
 * Reads a mount's schedule row, with how many seconds from now it is due.
 * @param mountId The mount.
 * @returns Its failures, last code and seconds until due, or undefined when it has no row.
 */
async function rowOf(mountId: string) {
  return database()
    .selectFrom('schedules')
    .select([
      'failures',
      'last_code',
      sql<number>`round(extract(epoch FROM due_at - now()))::int`.as('due_in'),
    ])
    .where('mount_id', '=', mountId)
    .executeTakeFirst();
}

describe('runSchedules', () => {
  test('runs a due mount once when two passes run at the same time, and pushes it a period forward', async () => {
    const { schedule, runs } = counted();
    const options = optionsOf(new Map([['twin', schedule]]));
    const [first, second] = await Promise.all([
      runSchedules(database(), options),
      runSchedules(database(), options),
    ]);
    expect(runs.count).toBe(1);
    expect(
      [first, second].map((tally) => (tally.ok ? tally.value.ran : -1)).toSorted((a, b) => a - b),
    ).toEqual([0, 1]);
    expect(await rowOf('twin')).toEqual({ failures: 0, last_code: null, due_in: 600 });
  });

  test('leaves a mount that is not due', async () => {
    await database()
      .insertInto('schedules')
      .values({ mount_id: 'later', due_at: sql<Date>`now() + interval '1 hour'` })
      .execute();
    const { schedule, runs } = counted();
    const tally = await runSchedules(database(), optionsOf(new Map([['later', schedule]])));
    expect(tally).toEqual(ok({ ran: 0, failed: 0, failures: [] }));
    expect(runs.count).toBe(0);
  });

  test('never claims a due mount this release does not know', async () => {
    await database().insertInto('schedules').values({ mount_id: 'stranger' }).execute();
    const { schedule, runs } = counted();
    const tally = await runSchedules(database(), optionsOf(new Map([['known', schedule]])));
    expect(tally).toEqual(ok({ ran: 1, failed: 0, failures: [] }));
    expect(runs.count).toBe(1);
    expect((await rowOf('stranger'))?.due_in).toBeLessThanOrEqual(0);
  });

  test('records a failed run by its code, and clears it at the next run that succeeds', async () => {
    const broken = counted(err(failure('error_test_unavailable')));
    const failed = await runSchedules(database(), optionsOf(new Map([['flaky', broken.schedule]])));
    expect(failed).toEqual(
      ok({ ran: 1, failed: 1, failures: [{ mountId: 'flaky', code: 'error_test_unavailable' }] }),
    );
    expect(await rowOf('flaky')).toEqual({
      failures: 1,
      last_code: 'error_test_unavailable',
      due_in: 600,
    });
    await database()
      .updateTable('schedules')
      .set({ due_at: sql<Date>`now()` })
      .where('mount_id', '=', 'flaky')
      .execute();
    const mended = counted();
    const passed = await runSchedules(database(), optionsOf(new Map([['flaky', mended.schedule]])));
    expect(passed).toEqual(ok({ ran: 1, failed: 0, failures: [] }));
    expect(await rowOf('flaky')).toEqual({ failures: 0, last_code: null, due_in: 600 });
  });

  test('aborts the signal of a run that outlasts its timeout, and records its failure', async () => {
    const seen: AbortSignal[] = [];
    const slow: Schedule = {
      everyMinutes: 5,
      run: (signal) => {
        seen.push(signal);
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve(err(failure('error_test_timeout'))));
        });
      },
    };
    const options = { ...optionsOf(new Map([['slow', slow]])), timeoutMilliseconds: 50 };
    const tally = await runSchedules(database(), options);
    expect(seen.map((signal) => signal.aborted)).toEqual([true]);
    expect(tally).toEqual(
      ok({ ran: 1, failed: 1, failures: [{ mountId: 'slow', code: 'error_test_timeout' }] }),
    );
    expect(await rowOf('slow')).toEqual({
      failures: 1,
      last_code: 'error_test_timeout',
      due_in: 300,
    });
  });
});
