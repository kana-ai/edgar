import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { jsonb } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { summarizeDay } from '../../src/scheduler/summary';
import { markReplay, placeRun, seedProject, seedRun } from '../seed';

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

const finished = new Date('2099-01-02T06:00:00.000Z');

/** What each status a test seeds needs besides itself, as the runs constraints ask. */
const shapes = {
  pending: {},
  succeeded: { finished_at: finished },
  failed: { finished_at: finished, failure: jsonb({ kind: 'internal' }) },
  cancelled: { finished_at: finished },
  waiting: { waiting_on: 'person' },
  parked: { park_reason: 'error_test_parked' },
} as const;

/**
 * Seeds runs of each status, created at the given times, each a replay of the one before when asked.
 * @param runs Each run's status, when it was created, and whether it is a replay.
 * @returns Once seeded.
 */
async function seedRuns(
  runs: readonly (readonly [keyof typeof shapes, string, 'replay'?])[],
): Promise<void> {
  const project = await seedProject(database());
  for (const [status, created, replay] of runs) {
    const run = await seedRun(database(), project);
    if (replay !== undefined) await markReplay(database(), run, run);
    await placeRun(database(), run, 'running');
    await database()
      .updateTable('runs')
      .set({ ...shapes[status], status, created_at: new Date(created) })
      .where('id', '=', run)
      .execute();
  }
}

/**
 * Reads the daily summaries queued.
 * @returns Their dedupe keys and payloads.
 */
async function summaries() {
  return database()
    .selectFrom('outbox')
    .select(['dedupe_key', 'run_id', 'payload'])
    .where('dedupe_key', 'like', 'health:daily:%')
    .orderBy('id')
    .execute();
}

describe('summarizeDay', () => {
  test('queues one summary of the last 24 hours per UTC day from 08:00, counting runs by status and leaving replays out', async () => {
    await seedRuns([
      ['succeeded', '2099-01-01T07:00:00.000Z'],
      ['succeeded', '2099-01-02T01:00:00.000Z'],
      ['failed', '2099-01-02T02:00:00.000Z'],
      ['cancelled', '2099-01-02T03:00:00.000Z'],
      ['waiting', '2099-01-02T04:00:00.000Z'],
      ['pending', '2099-01-02T05:00:00.000Z'],
      ['parked', '2099-01-02T06:00:00.000Z'],
      ['failed', '2099-01-02T06:00:00.000Z', 'replay'],
    ]);
    expect(await summarizeDay(database(), new Date('2099-01-02T07:59:00.000Z'))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await summaries()).toEqual([]);
    await summarizeDay(database(), new Date('2099-01-02T08:00:00.000Z'));
    await summarizeDay(database(), new Date('2099-01-02T20:00:00.000Z'));
    expect(await summaries()).toEqual([
      {
        dedupe_key: 'health:daily:2099-01-02',
        run_id: null,
        payload: {
          kind: 'health',
          state: 'daily',
          summary:
            'In the last 24 hours, 6 runs started: 1 succeeded, 1 failed, 1 cancelled; 1 waiting on a person, 1 waiting on an event, 1 still running.',
        },
      },
    ]);
    const runs = await database().selectFrom('runs').select('status').execute();
    expect(runs).toHaveLength(8);
  });
});
