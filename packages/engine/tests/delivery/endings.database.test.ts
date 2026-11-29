import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { endedText, tellEnded } from '../../src/delivery/endings';
import { owe } from '../../src/delivery/owe';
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

/**
 * Reads the health notices queued for a run.
 * @param run The run.
 * @returns Their dedupe keys and payloads.
 */
async function healthOf(run: RunId) {
  return database()
    .selectFrom('outbox')
    .select(['dedupe_key', 'payload'])
    .where('run_id', '=', run)
    .where('dedupe_key', 'like', '%:health-%')
    .execute();
}

describe('tellEnded', () => {
  test('queues one budget health notice naming the card title, and a second pass queues nothing more', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, 'budget');
        return ok(undefined);
      });
    await end();
    await end();
    expect(await healthOf(fence.runId)).toEqual([
      {
        dedupe_key: `${fence.runId}:health-budget`,
        payload: {
          kind: 'health',
          state: 'budget',
          summary:
            'The run for "Test run" spent its whole budget and stopped. Retry it from its page to give it a fresh budget.',
        },
      },
    ]);
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [1],
      notices: [endedNotice(fence.runId, 'failed')],
    });
  });

  test('queues no health notice for an ending that is not the budget', async () => {
    const fence = await runningRun(database());
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'deadline');
      return ok(undefined);
    });
    expect(await healthOf(fence.runId)).toEqual([]);
  });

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

  test('tells no card a run without one, and posts one ended notice of its own for a run that never posted', async () => {
    const fence = await runningRun(database());
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [],
      notices: [{ kind: 'ended', card: { title: 'Test run' }, text: endedText('failed') }],
    });
  });

  test("posts one ended notice with the card's key and the comment's sentence for a run on a card that never posted, and a second pass posts nothing more", async () => {
    const fence = await runningRun(database());
    await database()
      .updateTable('runs')
      .set({ ticket: 'ENG-412', settings: jsonb({ tracker: 'linear' }) })
      .where('id', '=', fence.runId)
      .execute();
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, { stage: 'plan' });
        return ok(undefined);
      });
    await end();
    await end();
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [1],
      notices: [
        {
          kind: 'ended',
          card: { id: 'ENG-412', title: 'Test run' },
          text: endedText({ stage: 'plan' }),
        },
      ],
    });
  });
});
