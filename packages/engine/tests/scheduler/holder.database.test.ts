import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { holdRun, type HolderContext } from '../../src/scheduler/holder';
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

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

describe('holdRun', () => {
  test('marks the run it was executing crashed, with its worker, before a bug ends the holder', async () => {
    const fence = await claimRun(
      database(),
      await seedRun(database(), await seedProject(database())),
    );
    const context: HolderContext = {
      database: database(),
      release,
      workflows: new Map(),
      shutdown: new AbortController().signal,
      random: () => 0.5,
      log: () => undefined,
    };
    const held = await holdRun(context, fence).then(
      () => 'released',
      () => 'threw',
    );
    const marks = await database()
      .selectFrom('step_events')
      .select(['epoch', 'data'])
      .where('run_id', '=', fence.runId)
      .where('type', '=', 'run_crashed')
      .execute();
    expect(held).toBe('threw');
    expect(marks).toEqual([{ epoch: fence.epoch, data: { worker: fence.workerId } }]);
  });
});
