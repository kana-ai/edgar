import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { endedText, tellCancelled, tellEnded } from '../../src/delivery/endings';
import { cancelRun } from '../../src/store/cancel';
import { append } from '../../src/store/guard';
import type { Fence } from '../../src/store/leases';
import { owe } from '../../src/delivery/owe';
import {
  endedNotice,
  release,
  runningRun,
  seedCardThread,
  seedProject,
  seedRun,
  seedStep,
  sendBack,
  toldOf,
} from '../seed';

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

/**
 * Names a person who asked for a run.
 * @param run The run.
 * @returns Once named.
 */
async function askedBy(run: RunId): Promise<void> {
  const asker = crypto.randomUUID();
  const member = await database()
    .insertInto('members')
    .values({ identity: asker, email: `${asker}@example.com`, display_name: 'Gil' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database()
    .updateTable('runs')
    .set({ requested_by: member.id })
    .where('id', '=', run)
    .execute();
}

/**
 * Records that a new version adopted a run.
 * @param fence The run's holder.
 * @returns Once recorded.
 */
async function adopted(fence: Fence): Promise<void> {
  const recorded = await transaction(database(), (open) =>
    append(open, {
      runId: fence.runId,
      actor: { kind: 'engine', id: 'adopter' },
      release,
      event: { type: 'run_resumed', data: { adopted: { from: 'a', to: 'b' } } },
    }),
  );
  if (!recorded.ok) throw new Error('the adoption was refused', { cause: recorded.error });
}

/**
 * Marks the comments a run owes as delivered now, as a delivery lane does.
 * @param run The run.
 * @returns Once marked.
 */
async function delivered(run: RunId): Promise<void> {
  await database()
    .updateTable('owed_writes')
    .set({
      status: 'settled',
      delivered_version: sql<number>`version`,
      updated_at: sql<Date>`now()`,
    })
    .where('run_id', '=', run)
    .execute();
}

/**
 * Reads what the person who asked for a run was told about how it ended.
 * @param run The run.
 * @returns The stored notices, one for each channel.
 */
async function personalTexts(run: RunId): Promise<readonly unknown[]> {
  const rows = await database()
    .selectFrom('outbox')
    .select('payload')
    .where('run_id', '=', run)
    .where('dedupe_key', 'like', `${run}:requester-ended%`)
    .orderBy('id')
    .execute();
  return rows.map((row) => row.payload);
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

  test('tells the card, the thread and whoever asked again after a person sent a parked run back, once each time', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await askedBy(fence.runId);
    const end = (ending: 'crashed' | 'failed') =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, ending);
        return ok(undefined);
      });
    await end('crashed');
    await end('crashed');
    await delivered(fence.runId);
    await sendBack(database(), fence.runId);
    await end('crashed');
    await end('crashed');
    await delivered(fence.runId);
    await sendBack(database(), fence.runId);
    await end('failed');
    await end('failed');
    const failed = endedNotice(fence.runId, 'failed');
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [3],
      notices: [failed, failed, failed],
    });
    expect(await personalTexts(fence.runId)).toHaveLength(6);
  });

  test('tells nothing again after a new version adopted a parked run', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, 'crashed');
        return ok(undefined);
      });
    await end();
    await adopted(fence);
    await end();
    expect(await toldOf(database(), fence.runId)).toEqual({
      comments: [1],
      notices: [endedNotice(fence.runId, 'failed')],
    });
  });

  test('tells the card again when the comment of the park was delivered only after the run was sent back', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = (ending: 'crashed' | 'failed') =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, ending);
        return ok(undefined);
      });
    await end('crashed');
    await sendBack(database(), fence.runId);
    await delivered(fence.runId);
    await end('failed');
    expect((await toldOf(database(), fence.runId)).comments).toEqual([2]);
  });

  test('keeps what a halting step owed after a return, though no comment of the park had gone out', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = (ending: 'crashed' | 'failed') =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, ending);
        return ok(undefined);
      });
    await end('crashed');
    await sendBack(database(), fence.runId);
    await transaction(database(), async (open) => {
      await owe(open, {
        extension: 'linear',
        target: 'ENG-412',
        slot: `comment:ended:${fence.runId}`,
        desired: 'Halted by the workflow.',
        runId: fence.runId,
      });
      return ok(undefined);
    });
    await end('failed');
    const comment = await database()
      .selectFrom('owed_writes')
      .select(['desired', 'version'])
      .where('run_id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(comment).toEqual({ desired: 'Halted by the workflow.', version: 2 });
  });

  test('a return of one run tells nothing again for another', async () => {
    const [returned, parked] = [await runningRun(database()), await runningRun(database())];
    await seedCardThread(database(), returned.runId);
    await seedCardThread(database(), parked.runId);
    const end = (run: RunId) =>
      transaction(database(), async (open) => {
        await tellEnded(open, run, 'crashed');
        return ok(undefined);
      });
    await end(returned.runId);
    await end(parked.runId);
    await sendBack(database(), returned.runId);
    await end(parked.runId);
    expect((await toldOf(database(), parked.runId)).comments).toEqual([1]);
    expect((await toldOf(database(), parked.runId)).notices).toHaveLength(1);
  });

  test('keeps the comment a halting step owed after the run was sent back, though the park owed one before', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = (ending: 'crashed' | 'failed') =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, ending);
        return ok(undefined);
      });
    await end('crashed');
    await delivered(fence.runId);
    await sendBack(database(), fence.runId);
    await transaction(database(), async (open) => {
      await owe(open, {
        extension: 'linear',
        target: 'ENG-412',
        slot: `comment:ended:${fence.runId}`,
        desired: 'Halted by the workflow.',
        runId: fence.runId,
      });
      return ok(undefined);
    });
    await end('failed');
    const comment = await database()
      .selectFrom('owed_writes')
      .select(['desired', 'version'])
      .where('run_id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    expect(comment).toEqual({ desired: 'Halted by the workflow.', version: 2 });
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

  test('tells no card a run without one, and posts in no channel for a run that never posted', async () => {
    const fence = await runningRun(database());
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [], notices: [] });
  });

  test('tells the card once and posts in no channel for a run on a card that never posted, and a second pass owes nothing more', async () => {
    const fence = await runningRun(database());
    await database()
      .updateTable('runs')
      .set({
        ticket: '00000000-0000-4000-8000-000000000412',
        input: jsonb({ item: { key: 'ENG-412' } }),
        settings: jsonb({ tracker: 'linear' }),
      })
      .where('id', '=', fence.runId)
      .execute();
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, { stage: 'plan' });
        return ok(undefined);
      });
    await end();
    await end();
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [1], notices: [] });
  });

  test("names the card in its thread by the card's short key, never the tracker's own id, with the comment's sentence", async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await database()
      .updateTable('runs')
      .set({
        ticket: '00000000-0000-4000-8000-000000000412',
        input: jsonb({ item: { key: 'ENG-412' } }),
      })
      .where('id', '=', fence.runId)
      .execute();
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, { stage: 'plan' });
      return ok(undefined);
    });
    expect(await toldOf(database(), fence.runId)).toMatchObject({
      notices: [
        {
          kind: 'question_update',
          update: {
            kind: 'ended',
            said: endedText({ stage: 'plan' }),
            link: 'Open run ENG-412',
            brief: 'The plan step ran out of time. Its card says how to give it longer.',
          },
        },
      ],
    });
  });

  test("names a retry from a later stage by the first run's card key, though its own input is that stage's state", async () => {
    const first = await runningRun(database());
    await database()
      .updateTable('runs')
      .set({
        input: jsonb({ item: { key: 'ENG-412', url: 'https://tracker.example.com/ENG-412' } }),
      })
      .where('id', '=', first.runId)
      .execute();
    const retry = await runningRun(database());
    await seedCardThread(database(), retry.runId);
    await database()
      .updateTable('runs')
      .set({
        retry_of: first.runId,
        retry_from_stage: 2,
        input: jsonb({ input: { item: { key: 'ENG-412' } }, plan: 'unused' }),
      })
      .where('id', '=', retry.runId)
      .execute();
    await transaction(database(), async (open) => {
      await tellEnded(open, retry.runId, 'deadline');
      return ok(undefined);
    });
    expect(await toldOf(database(), retry.runId)).toMatchObject({
      notices: [{ kind: 'question_update', update: { kind: 'ended', link: 'Open run ENG-412' } }],
    });
  });

  test('names the step a failed run stopped at, its cause, and its run page by the card and step, and never says to retry a failure that will not pass', async () => {
    const fence = await stoppedAt('triage', {
      message: 'The program claude could not be checked',
      retry: 'permanent',
    });
    const page = (run: RunId) => `https://edgar.example.com/runs/${run}`;
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed', page);
      return ok(undefined);
    });
    const said =
      'I stopped at the Triage step. The program claude could not be checked. A person needs to look at it before it is retried.';
    expect(await commentOf(fence.runId)).toBe(
      `${said}\n\n[Open run ENG-412 · Triage](${page(fence.runId)})`,
    );
    expect(await toldOf(database(), fence.runId)).toMatchObject({
      notices: [
        { update: { kind: 'ended', outcome: 'failed', said, link: 'Open run ENG-412 · Triage' } },
      ],
    });
  });

  test('tells the person who started a failed run the cause the card hears, not only that it stopped', async () => {
    const fence = await stoppedAt('triage', {
      message: 'The card could not be read',
      retry: 'permanent',
    });
    const starter = await database()
      .insertInto('members')
      .values({ identity: 'gil', email: 'gil@example.com', display_name: 'Gil' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await database()
      .updateTable('runs')
      .set({ requested_by: starter.id })
      .where('id', '=', fence.runId)
      .execute();
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    const told = await database()
      .selectFrom('outbox')
      .select('payload')
      .where('run_id', '=', fence.runId)
      .where('dedupe_key', '=', `${fence.runId}:requester-ended`)
      .execute();
    const payload = {
      kind: 'ended',
      outcome: 'stopped',
      card: { id: 'ENG-412', title: 'Test run' },
      text: 'I stopped at the Triage step. The card could not be read. A person needs to look at it before it is retried.',
      link: 'Open run',
    };
    expect(told.map((row) => row.payload)).toEqual([payload, payload]);
  });

  test('says to retry a failed run only when its failure may pass on its own', async () => {
    const fence = await stoppedAt('open_pull', {
      message: 'GitHub did not answer.',
      retry: 'temporary',
    });
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    expect(await commentOf(fence.runId)).toBe(
      'I stopped at the Open pull step. GitHub did not answer. If it looks like a one-off, retry the run from its page and I will pick it up again.',
    );
  });

  test('names the step a crashed run broke off at', async () => {
    const fence = await stoppedAt('implement', null);
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'crashed');
      return ok(undefined);
    });
    expect(await commentOf(fence.runId)).toStartWith(
      'I stopped at the Implement step: the run broke off too many times',
    );
  });
});

/**
 * Seeds a running run on card ENG-412 whose given step is unfinished and whose failure is the given one.
 * @param step The unfinished step's name.
 * @param failure The run's failure, or null.
 * @returns The run's fence.
 */
async function stoppedAt(
  step: string,
  failure: { readonly message: string; readonly retry: string } | null,
) {
  const fence = await runningRun(database());
  await seedCardThread(database(), fence.runId);
  await database()
    .updateTable('runs')
    .set({
      input: jsonb({ item: { key: 'ENG-412' } }),
      failure: failure === null ? null : jsonb(failure),
    })
    .where('id', '=', fence.runId)
    .execute();
  await seedStep(database(), {
    run_id: fence.runId,
    name: step,
    kind: 'agent',
    status: 'failed',
    finished_at: new Date(),
    attempt: 1,
    iteration: 0,
  });
  return fence;
}

/**
 * Reads the comment a run's ending owes its card.
 * @param run The run.
 * @returns The comment's text.
 */
async function commentOf(run: RunId): Promise<unknown> {
  const row = await database()
    .selectFrom('owed_writes')
    .select('desired')
    .where('run_id', '=', run)
    .where('slot', '=', `comment:ended:${run}`)
    .executeTakeFirstOrThrow();
  return row.desired;
}

describe('tellCancelled', () => {
  test('tells the thread and whoever asked that a parked run was cancelled after it was sent back', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    await askedBy(fence.runId);
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'crashed');
      return ok(undefined);
    });
    await sendBack(database(), fence.runId);
    await transaction(database(), async (open) => {
      await tellCancelled(open, fence.runId);
      return ok(undefined);
    });
    const told = await toldOf(database(), fence.runId);
    expect(told.notices).toEqual([
      endedNotice(fence.runId, 'failed'),
      endedNotice(fence.runId, 'cancelled'),
    ]);
    expect(await personalTexts(fence.runId)).toMatchObject([
      { outcome: 'stopped' },
      { outcome: 'stopped' },
      { outcome: 'cancelled' },
      { outcome: 'cancelled' },
    ]);
  });

  test('tells the card who cancelled a run from the web app and what they said, once, and the starter why', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await seedCardThread(database(), run);
    const member = await database()
      .insertInto('members')
      .values({ identity: 'flo', email: 'flo@example.com', display_name: 'Flo' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const cancel = () =>
      transaction(database(), (open) =>
        cancelRun(open, run, { kind: 'member', id: member.id }, release, {
          reason: 'duplicate of another card',
        }),
      );
    expect((await cancel()).ok).toBe(true);
    expect((await cancel()).ok).toBe(true);
    expect(await commentOf(run)).toBe(
      'I stopped: Flo cancelled this run. They said: "duplicate of another card"',
    );
    expect((await toldOf(database(), run)).comments).toEqual([1]);
  });

  test('tells no card, thread or starter of a quiet cancel', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await seedCardThread(database(), run);
    await askedBy(run);
    const member = await database()
      .insertInto('members')
      .values({ identity: 'hal', email: 'hal@example.com', display_name: 'Hal' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const cancelled = await transaction(database(), (open) =>
      cancelRun(open, run, { kind: 'member', id: member.id }, release, {
        reason: 'old run',
        quiet: true,
      }),
    );
    expect(cancelled.ok).toBe(true);
    expect(await toldOf(database(), run)).toEqual({ comments: [], notices: [] });
    expect(await personalTexts(run)).toEqual([]);
  });
});
