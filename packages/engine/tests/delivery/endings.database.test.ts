import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { tellEnded } from '../../src/delivery/endings';
import { owe } from '../../src/delivery/owed';
import { endedNotice, runningRun, seedCardThread, toldOf } from '../seed';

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

describe('tellEnded', () => {
  test('owes one card comment and one thread update, and a second pass owes nothing more', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, 'deadline');
        return ok(undefined);
      });
    await end();
    await end();
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [1],
      notices: [endedNotice(fence.runId, 'timed_out')],
    });
  });

  test('keeps the comment a halting step already owed, and still tells the thread', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await transaction(database(), async (open) => {
      await owe(open, {
        extension: 'linear',
        target: 'ENG-412',
        slot: `comment:ended:${fence.runId}`,
        desired: 'Halted by the workflow.',
        runId: fence.runId,
      });
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    const comment = await database()
      .selectFrom('owed_writes')
      .select('desired')
      .where('run_id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(comment.desired).toBe('Halted by the workflow.');
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [1],
      notices: [endedNotice(fence.runId, 'failed')],
    });
  });

  test('tells no card a run without one, and opens no thread for a run that never posted', async () => {
    const fence = await runningRun(database());
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [], notices: [] });
  });
});
