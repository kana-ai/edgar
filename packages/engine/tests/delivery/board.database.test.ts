import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type RunId } from '@edgar/core';
import { jsonb, transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { z } from 'zod';
import { defaultRetryPolicy } from '../../src/budget/budget';
import { defineAgentStep, defineLocalStep } from '../../src/steps/define';
import { insertStep } from '../../src/steps/execute';
import { commit } from '../../src/store/guard';
import type { Fence } from '../../src/store/leases';
import { release, runningRun, seedCardThread } from '../seed';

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

const implement = defineAgentStep({
  name: 'implement',
  stage: 3,
  kind: 'agent',
  agent: 'implementer',
  retry: defaultRetryPolicy,
  input: z.object({}),
  output: z.object({}),
  task: () => ({ prompt: 'Make the change.' }),
});

const read = defineLocalStep({
  name: 'implemented',
  stage: 3,
  kind: 'local',
  input: z.object({}),
  output: z.object({}),
  run: async () => ok({}),
});

/**
 * Seeds a running run on its own card in a tracker.
 * @param card The card.
 * @returns The run's fence.
 */
async function cardRun(card: string): Promise<Fence> {
  const fence = await runningRun(database());
  await seedCardThread(database(), fence.runId);
  await database()
    .updateTable('runs')
    .set({ ticket: card })
    .where('id', '=', fence.runId)
    .execute();
  return fence;
}

/**
 * Starts a step of a run, as the holder does.
 * @param fence The run's fence.
 * @param definition The step.
 * @param seq Its place in the run.
 * @returns Once started.
 */
async function start(
  fence: Fence,
  definition: typeof implement | typeof read,
  seq: number,
): Promise<void> {
  const base = { runId: fence.runId, actor: { kind: 'holder', fence } as const, release };
  await transaction(database(), async (open) =>
    insertStep(open, { base, definition, seq, iteration: 0, input: {} }),
  );
}

/**
 * Moves a running run on, as the holder does.
 * @param fence The run's fence.
 * @param to Where it goes.
 * @returns The commit.
 */
async function move(fence: Fence, to: 'waiting' | 'failed' | 'succeeded') {
  const event = {
    waiting: 'run_waiting',
    failed: 'run_failed',
    succeeded: 'run_succeeded',
  } as const;
  const set = {
    waiting: { waiting_on: 'person' },
    failed: { failure: jsonb({ kind: 'internal' }) },
    succeeded: {},
  } as const;
  return transaction(database(), async (open) =>
    commit(open, {
      runId: fence.runId,
      actor: { kind: 'holder', fence },
      release,
      run: { from: 'running', to, set: set[to] },
      event: { type: event[to], data: {} },
    }),
  );
}

/**
 * Reads the labels a card is owed, by group, with the version of each.
 * @param card The card.
 * @returns The labels each group puts on, and its version.
 */
async function boardOf(card: string) {
  const rows = await database()
    .selectFrom('owed_writes')
    .select(['slot', 'desired', 'version'])
    .where('target', '=', card)
    .where('slot', 'like', 'labels:%')
    .orderBy('slot')
    .execute();
  return rows.map((row) => {
    const group = z
      .object({ on: z.array(z.string()) })
      .parse(JSON.parse(z.string().parse(row.desired)));
    return [row.slot, group.on, row.version] as const;
  });
}

describe('the board labels on a run card', () => {
  test("an agent step starting puts its stage and Edgar's working label on the card, once, and a quick step changes nothing", async () => {
    const fence = await cardRun('ENG-501');
    await start(fence, implement, 0);
    await start(fence, read, 1);
    await start(fence, implement, 2);
    expect(await boardOf('ENG-501')).toEqual([
      ['labels:owner', ['edgar:working'], 1],
      ['labels:stage', ['edgar:stage:implement'], 1],
    ]);
  });

  test('a run that waits on a person says so and names no stage', async () => {
    const fence = await cardRun('ENG-502');
    await start(fence, implement, 0);
    expect((await move(fence, 'waiting')).ok).toBe(true);
    expect(await boardOf('ENG-502')).toEqual([
      ['labels:owner', ['edgar:needs-human'], 2],
      ['labels:stage', [], 2],
    ]);
  });

  test('a failed run waits on a person, and a finished one on nobody', async () => {
    const failed = await cardRun('ENG-503');
    const finished = await cardRun('ENG-504');
    await start(failed, implement, 0);
    await start(finished, implement, 0);
    expect((await move(failed, 'failed')).ok).toBe(true);
    expect((await move(finished, 'succeeded')).ok).toBe(true);
    expect((await boardOf('ENG-503')).map(([slot, on]) => [slot, on])).toEqual([
      ['labels:owner', ['edgar:needs-human']],
      ['labels:stage', []],
    ]);
    expect((await boardOf('ENG-504')).map(([slot, on]) => [slot, on])).toEqual([
      ['labels:owner', []],
      ['labels:stage', []],
    ]);
  });

  test('a run that answers a question asked on a card, one with no tracker, or one part of a change another run labels, labels nothing', async () => {
    const answer = await cardRun('ENG-505');
    const untracked = await cardRun('ENG-506');
    const part = await cardRun('ENG-507');
    await setRun(answer.runId, { trigger_key: 'answer:c-1' });
    await setRun(part.runId, { trigger_key: `part:${answer.runId}:api` });
    await setRun(untracked.runId, { settings: JSON.stringify({ tracker: 'none' }) });
    await start(answer, implement, 0);
    await start(untracked, implement, 0);
    await start(part, implement, 0);
    expect(await boardOf('ENG-505')).toEqual([]);
    expect(await boardOf('ENG-506')).toEqual([]);
    expect(await boardOf('ENG-507')).toEqual([]);
  });
});

/**
 * Changes a seeded run's columns.
 * @param run The run.
 * @param set The columns.
 * @returns Once changed.
 */
async function setRun(
  run: RunId,
  set: { readonly trigger_key?: string; readonly settings?: string },
): Promise<void> {
  await database().updateTable('runs').set(set).where('id', '=', run).execute();
}
