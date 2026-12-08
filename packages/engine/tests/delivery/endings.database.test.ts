import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { z } from 'zod';
import { endedText, tellCancelled, tellEnded } from '../../src/delivery/endings';
import { cancelRun } from '../../src/store/cancel';
import { append } from '../../src/store/guard';
import type { Fence } from '../../src/store/leases';
import { owe } from '../../src/delivery/owe';
import { oweCardMove } from '../../src/feeds/moves';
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
  test('tells a run that spent its budget on its card only, with no health notice and no thread update', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, 'budget');
        return ok(undefined);
      });
    await end();
    await end();
    expect(await healthOf(fence.runId)).toEqual([]);
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [1], notices: [] });
  });

  test('queues no health notice for an ending that is not the budget', async () => {
    const fence = await runningRun(database());
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'deadline');
      return ok(undefined);
    });
    expect(await healthOf(fence.runId)).toEqual([]);
  });

  test('owes one card comment and no thread update, and a second pass owes nothing more', async () => {
    const fence = await runningRun(database());
    await seedCardThread(database(), fence.runId);
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, fence.runId, 'deadline');
        return ok(undefined);
      });
    await end();
    await end();
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [1], notices: [] });
  });

  test('tells the card again after a person sent a parked run back, once each time, and never the thread or whoever asked', async () => {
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
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [3], notices: [] });
    expect(await personalTexts(fence.runId)).toEqual([]);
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
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [1], notices: [] });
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
    expect(await toldOf(database(), parked.runId)).toEqual({ comments: [1], notices: [] });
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

  test('keeps the comment a halting step already owed, and tells no thread', async () => {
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
    expect(await toldOf(database(), fence.runId)).toEqual({ comments: [1], notices: [] });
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
    const page = (run: RunId) => `https://edgar.example.com/runs/${run}`;
    await transaction(database(), async (open) => {
      await tellEnded(open, retry.runId, 'deadline', page);
      return ok(undefined);
    });
    expect(await commentOf(retry.runId)).toEndWith(`[Open run ENG-412](${page(retry.runId)})`);
  });

  test('says why a failed run stopped and links its run page by the card, never naming a step, and never says to retry a failure that will not pass', async () => {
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
      'I stopped. The program claude could not be checked. A person needs to look at it before it is retried.';
    expect(await commentOf(fence.runId)).toBe(
      `${said}\n\n[Open run ENG-412](${page(fence.runId)})`,
    );
    expect((await toldOf(database(), fence.runId)).notices).toEqual([]);
  });

  test('tells the person who started a failed run nothing, since its card holds the cause', async () => {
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
    expect(told).toEqual([]);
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
      'I stopped. GitHub did not answer. If it looks like a one-off, retry the run from its page and I will pick it up again.',
    );
  });

  test("says what a person can do next in the words of the failure's fix, once, in place of the general line", async () => {
    const fence = await stoppedAt('ended', {
      message: 'My review still blocks this change.',
      retry: 'permanent',
      kind: 'rejected',
      fix: 'Answer in the thread with how to settle what the review found, or make the change by hand.',
    });
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    expect(await commentOf(fence.runId)).toBe(
      'I stopped. My review still blocks this change. Answer in the thread with how to settle what the review found, or make the change by hand.',
    );
  });

  test('a fault in EDGAR itself never quotes its cause or its fix, which name its own steps', async () => {
    const fence = await stoppedAt('bounced', {
      message: 'Step bounced returned an output that is not JSON or does not match its schema.',
      retry: 'permanent',
      kind: 'internal',
      fix: 'Fix the step so it returns what its output schema declares.',
    });
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'failed');
      return ok(undefined);
    });
    expect(await commentOf(fence.runId)).toBe(endedText('failed'));
  });

  test('never names the step a crashed run broke off at, and points to its run page', async () => {
    const fence = await stoppedAt('implement', null);
    await transaction(database(), async (open) => {
      await tellEnded(open, fence.runId, 'crashed');
      return ok(undefined);
    });
    const said = await commentOf(fence.runId);
    expect(said).toStartWith('I stopped: the run broke off too many times');
    expect(said).not.toContain('Implement');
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
  failure: {
    readonly message: string;
    readonly retry: string;
    readonly kind?: string;
    readonly fix?: string;
  } | null,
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

describe('tellEnded on a team card whose feed moves its cards', () => {
  /**
   * Puts a running run on a card of a feed that names its states, as a team or an outside author's run, asked for by a member when one is named.
   * @param trust The run's trust.
   * @param asker Whether a member asked for the run.
   * @param took The move the run owed its card before it ended, as a card's run moves it to working when it starts, or false for none.
   * @returns The run.
   */
  async function onBoard(
    trust: 'team' | 'outside',
    asker: boolean,
    took: string | false = 'working',
  ): Promise<RunId> {
    const fence = await runningRun(database());
    const run = await database()
      .selectFrom('runs')
      .select('project_id')
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const statuses = {
      working: 'In Progress',
      review: 'In Review',
      waiting: 'Waiting',
      done: 'Done',
    };
    const card = `card-${crypto.randomUUID()}`;
    await database()
      .insertInto('feeds')
      .values({
        project_id: run.project_id,
        extension: 'cards',
        name: 'cards',
        settings: jsonb({ workflow: 'card.to-pr', tracker: 'none', statuses }),
        poll_seconds: 60,
      })
      .execute();
    await database()
      .updateTable('runs')
      .set({
        ticket: card,
        settings: jsonb({ mode: 'feeder_team', feed: 'cards', tracker: 'none' }),
        input: jsonb({ trust, item: { upstreamId: card } }),
      })
      .where('id', '=', fence.runId)
      .execute();
    if (asker) await askedBy(fence.runId);
    if (took !== false)
      await transaction(database(), async (open) => {
        await oweCardMove(open, fence.runId, card, took);
        return ok(undefined);
      });
    return fence.runId;
  }

  /**
   * Reads the state and assignee a run owes its card.
   * @param run The run.
   * @returns The state and who the card goes to, if anyone, or undefined when it owes no move.
   */
  async function movedOf(run: RunId) {
    const row = await database()
      .selectFrom('owed_writes')
      .select('desired')
      .where('run_id', '=', run)
      .where('slot', '=', 'status')
      .executeTakeFirst();
    if (row === undefined) return undefined;
    const move = z.object({ state: z.string(), assignee: z.string().optional() });
    const { state, assignee } = move.parse(JSON.parse(z.string().parse(row.desired)));
    return { state, assignee: assignee?.startsWith('person:') === true ? 'person' : assignee };
  }

  test.each([
    'deadline',
    'budget',
    'crashed',
    'failed',
    'unanswered',
    'unknown',
    'changed',
  ] as const)(
    'moves the card of a run the engine ended (%s) to waiting, with the member who asked for it, as a stopped run does',
    async (ending) => {
      const run = await onBoard('team', true);
      await transaction(database(), async (open) => {
        await tellEnded(open, run, ending);
        return ok(undefined);
      });
      expect(await movedOf(run)).toEqual({ state: 'Waiting', assignee: 'person' });
    },
  );

  test("hands the card of a run nobody asked for to nobody, and never moves an outside author's card", async () => {
    const run = await onBoard('team', false);
    const outside = await onBoard('outside', true);
    for (const each of [run, outside])
      await transaction(database(), async (open) => {
        await tellEnded(open, each, 'deadline');
        return ok(undefined);
      });
    expect(await movedOf(run)).toEqual({ state: 'Waiting', assignee: 'none' });
    expect(await movedOf(outside)).toEqual({ state: 'In Progress', assignee: undefined });
  });

  test('leaves alone a card a step already handed on, as to a person for a question, though nobody can take it', async () => {
    const run = await onBoard(
      'team',
      false,
      JSON.stringify({ stage: 'waiting', assignee: 'requester' }),
    );
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'unanswered');
      return ok(undefined);
    });
    expect(await movedOf(run)).toEqual({ state: 'Waiting', assignee: undefined });
  });

  test('leaves alone the card of a run that never moved it, as a pull request review that failed', async () => {
    const run = await onBoard('team', true, false);
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'failed');
      return ok(undefined);
    });
    expect(await movedOf(run)).toBeUndefined();
  });

  /**
   * Asks for a running run's cancel as the canceller does, then stops it as its holder does, which tells the cancel.
   * @param run The run.
   * @param by Who asked for the cancel.
   * @param quiet Whether the canceller asked that no one be told.
   * @returns Once told.
   */
  async function cancelled(
    run: RunId,
    by: { readonly kind: 'member' | 'feeder'; readonly id: string },
    quiet: boolean,
  ): Promise<void> {
    const asked = await transaction(database(), (open) =>
      cancelRun(open, run, by, release, { reason: 'stopped', ...(quiet ? { quiet } : {}) }),
    );
    expect(asked.ok).toBe(true);
    await transaction(database(), async (open) => {
      await tellCancelled(open, run);
      return ok(undefined);
    });
  }

  test('moves the card of a run a member cancelled quietly from review back to working, with no word to anyone', async () => {
    const run = await onBoard('team', true, 'review');
    await cancelled(run, { kind: 'member', id: 'gil' }, true);
    expect(await movedOf(run)).toEqual({ state: 'In Progress', assignee: undefined });
    expect(await toldOf(database(), run)).toEqual({ comments: [], notices: [] });
  });

  test('moves the card of a run a member cancelled to waiting, with the member who asked for it, as a stopped run does', async () => {
    const run = await onBoard('team', true, 'review');
    await cancelled(run, { kind: 'member', id: 'gil' }, false);
    expect(await movedOf(run)).toEqual({ state: 'Waiting', assignee: 'person' });
  });

  test('leaves alone the card of a run a feeder cancelled because its card was closed where it came from', async () => {
    const run = await onBoard('team', true, 'review');
    await cancelled(run, { kind: 'feeder', id: 'tracker' }, false);
    expect(await movedOf(run)).toEqual({ state: 'In Review', assignee: undefined });
  });

  test('leaves alone the card of a run a step declined, whose step moved the card itself', async () => {
    const run = await onBoard('team', true, 'review');
    await database()
      .updateTable('runs')
      .set({ failure: jsonb({ code: 'error_flow_declined' }) })
      .where('id', '=', run)
      .execute();
    await transaction(database(), async (open) => {
      await tellCancelled(open, run);
      return ok(undefined);
    });
    expect(await movedOf(run)).toEqual({ state: 'In Review', assignee: undefined });
  });
});

describe('tellCancelled', () => {
  test('tells the question thread once that a run is no longer needed when its card was closed where it came from, and whoever asked nothing', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await seedCardThread(database(), run);
    await askedBy(run);
    const cancel = () =>
      transaction(database(), (open) =>
        cancelRun(open, run, { kind: 'feeder', id: 'tracker' }, release, {
          reason: 'The card was closed where it came from.',
        }),
      );
    expect((await cancel()).ok).toBe(true);
    expect((await cancel()).ok).toBe(true);
    expect(await toldOf(database(), run)).toEqual({
      comments: [],
      notices: [endedNotice(run, 'cancelled')],
    });
    expect(await personalTexts(run)).toEqual([]);
  });

  test('tells nobody of a member who cancelled a run from the web app: no card, thread or starter', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await seedCardThread(database(), run);
    await askedBy(run);
    const member = await database()
      .insertInto('members')
      .values({ identity: 'flo', email: 'flo@example.com', display_name: 'Flo' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const cancelled = await transaction(database(), (open) =>
      cancelRun(open, run, { kind: 'member', id: member.id }, release, {
        reason: 'duplicate of another card',
      }),
    );
    expect(cancelled.ok).toBe(true);
    expect(await toldOf(database(), run)).toEqual({ comments: [], notices: [] });
    expect(await personalTexts(run)).toEqual([]);
  });

  test('tells no card, thread or starter of a quiet cancel', async () => {
    const run = await seedRun(database(), await seedProject(database()));
    await seedCardThread(database(), run);
    await askedBy(run);
    const cancelled = await transaction(database(), (open) =>
      cancelRun(open, run, { kind: 'feeder', id: 'tracker' }, release, {
        reason: 'old run',
        quiet: true,
      }),
    );
    expect(cancelled.ok).toBe(true);
    expect(await toldOf(database(), run)).toEqual({ comments: [], notices: [] });
    expect(await personalTexts(run)).toEqual([]);
  });
});

describe('tellEnded on a run whose item answers requests', () => {
  /**
   * Seeds a run of a pull request under review whose feed of the code mount names the board as its tracker.
   * @param settings The run's card settings: its card, or that it waits for one.
   * @returns The run.
   */
  async function reviewRun(settings: Readonly<Record<string, unknown>>): Promise<RunId> {
    const project = await seedProject(database());
    await database()
      .insertInto('feeds')
      .values({
        project_id: project,
        extension: 'code',
        name: 'reviews',
        settings: jsonb({ workflow: 'pr.review', tracker: 'board' }),
        poll_seconds: 60,
      })
      .execute();
    const run = await seedRun(database(), project);
    const input = { trust: 'team', item: { upstreamId: 'acme/web#12', request: 'head-a' } };
    await database()
      .updateTable('runs')
      .set({
        ticket: 'acme/web#12',
        settings: jsonb({ mode: 'feeder_team', feed: 'reviews', tracker: 'board', ...settings }),
        input: jsonb(input),
      })
      .where('id', '=', run)
      .execute();
    return run;
  }

  /**
   * Ends a run as the engine does, and reads the comments it owes.
   * @param run The run.
   * @returns Each comment's mount and target.
   */
  async function endedOn(run: RunId) {
    await transaction(database(), async (open) => {
      await tellEnded(open, run, 'deadline');
      return ok(undefined);
    });
    return database()
      .selectFrom('owed_writes')
      .select(['extension', 'target'])
      .where('run_id', '=', run)
      .where('slot', 'like', 'comment:ended:%')
      .orderBy('extension')
      .execute();
  }

  test('tells the pull request why it ended as well as its card on the board', async () => {
    const run = await reviewRun({ card: 'card-12' });
    expect(await endedOn(run)).toEqual([
      { extension: 'board', target: 'card-12' },
      { extension: 'code', target: 'acme/web#12' },
    ]);
  });

  test('tells only the pull request while its card waits to be named or filed, never the board under the pull request id', async () => {
    const run = await reviewRun({ held: true });
    expect(await endedOn(run)).toEqual([{ extension: 'code', target: 'acme/web#12' }]);
  });
});

describe('the ending of a part of a change across repositories', () => {
  /**
   * Seeds the run that planned a change, a retry of it, and a part the retry started on the same card, failed with a fix unless it is still open.
   * @param unfinished Whether the part has not ended, as one parked for a person has not.
   * @returns The first run that planned the change, the part and the part's project's slug.
   */
  async function failedPart(
    unfinished = false,
  ): Promise<{ first: RunId; part: RunId; slug: string }> {
    const first = await seedRun(database(), await seedProject(database()));
    const retry = await seedRun(database(), await seedProject(database()));
    await database()
      .updateTable('runs')
      .set({ retry_of: first, retry_from_stage: 0 })
      .where('id', '=', retry)
      .execute();
    const project = await seedProject(database());
    const part = await seedRun(database(), project, `part:${retry}:api`);
    await database()
      .updateTable('runs')
      .set({
        ...(unfinished ? {} : { status: 'failed', finished_at: new Date() }),
        ticket: 'ENG-412',
        settings: jsonb({ tracker: 'linear' }),
        failure: jsonb({ kind: 'unavailable', message: 'The checks fail.', fix: 'Fix them.' }),
      })
      .where('id', '=', part)
      .execute();
    const { slug } = await database()
      .selectFrom('projects')
      .select('slug')
      .where('id', '=', project)
      .executeTakeFirstOrThrow();
    return { first, part, slug };
  }

  test('tells the first run that planned the change once, with why and the fix, and owes the shared card nothing', async () => {
    const { first, part, slug } = await failedPart();
    const end = () =>
      transaction(database(), async (open) => {
        await tellEnded(open, part, 'failed');
        return ok(undefined);
      });
    await end();
    await end();
    expect(await toldOf(database(), part)).toEqual({ comments: [], notices: [] });
    const kept = await database()
      .selectFrom('signals')
      .select(['run_id', 'name', 'dedupe_key', 'payload'])
      .where('dedupe_key', '=', part)
      .execute();
    expect(kept).toEqual([
      {
        run_id: first,
        name: 'part.ended',
        dedupe_key: part,
        payload: { project: slug, ending: 'failed', reason: 'The checks fail.', fix: 'Fix them.' },
      },
    ]);
  });

  test('a part a person cancels tells the first run that planned the change once, with the reason given, while a part a step ended told its own ending', async () => {
    const { first, part, slug } = await failedPart(true);
    await database().updateTable('runs').set({ failure: null }).where('id', '=', part).execute();
    const declined = (await failedPart(true)).part;
    for (const run of [part, part, declined]) {
      const cancelled = await transaction(database(), (open) =>
        cancelRun(open, run, { kind: 'member', id: 'gil' }, release, {
          reason: 'Not needed after all',
        }),
      );
      expect(cancelled.ok).toBe(true);
    }
    const kept = await database()
      .selectFrom('signals')
      .select(['run_id', 'dedupe_key', 'payload'])
      .where('dedupe_key', 'in', [part, declined])
      .execute();
    expect(kept).toEqual([
      {
        run_id: first,
        dedupe_key: part,
        payload: {
          project: slug,
          ending: 'failed',
          reason: 'It was cancelled: Not needed after all',
        },
      },
    ]);
    expect(await toldOf(database(), part)).toEqual({ comments: [], notices: [] });
  });

  test('a part that has not failed, such as one parked for a person, tells nobody yet, and still owes the card nothing', async () => {
    const { part } = await failedPart(true);
    await transaction(database(), async (open) => {
      await tellEnded(open, part, 'crashed');
      return ok(undefined);
    });
    expect(await toldOf(database(), part)).toEqual({ comments: [], notices: [] });
    const kept = await database()
      .selectFrom('signals')
      .select('id')
      .where('dedupe_key', '=', part)
      .execute();
    expect(kept).toEqual([]);
  });
});
