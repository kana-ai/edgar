import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { budgetAnswer, budgetQuestion } from '../../src/handlers/budget';
import { openQuestion } from '../../src/handlers/runs';
import { seedProject, seedRun, seedStep } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

const alpha = await seedProject(database, 'alpha');

/**
 * Seeds a run stopped at its budget: it waits on a person at the budget signal, in its open agent step, after a budget stop.
 * @param project The project id.
 * @returns The run and the agent step's ids.
 */
async function budgetStopped(project: string) {
  const run = await seedRun(database, project, {
    status: 'waiting',
    waiting_on: 'person',
    started_at: new Date(),
  });
  await database
    .updateTable('runs')
    .set({ wait_signal: 'budget', event_count: 1 })
    .where('id', '=', run)
    .execute();
  const step = await seedStep(database, run, {
    name: 'write',
    seq: 0,
    stage: 0,
    kind: 'agent',
    status: 'running',
    started_at: new Date(),
  });
  await database
    .insertInto('step_events')
    .values({
      run_id: run,
      n: 1,
      epoch: 0,
      type: 'budget_stop',
      actor_kind: 'engine',
      actor_id: 'test',
      release: 'test-release',
      data: jsonb({
        capMicroUsd: 2_000_000,
        spentMicroUsd: 2_020_081,
        question: { signal: 'budget', recommendedAddMicroUsd: 2_000_000 },
      }),
    })
    .execute();
  return { run, step };
}

describe('budgetQuestion', () => {
  test('a run stopped at its budget asks to continue with more money or stop, keyed by its agent step', async () => {
    const { run, step } = await budgetStopped(alpha);
    expect(await openQuestion(database, run)).toEqual({
      ok: true,
      value: {
        questionId: step,
        prompt: 'This run spent $2.02 of its $2.00 budget. Continue with $2.00 more, or stop?',
        options: [
          { optionId: 'continue', label: 'Continue with $2.00 more' },
          { optionId: 'stop', label: 'Stop' },
        ],
        recommendation: 'continue',
      },
    });
  });

  test('a run that waits on anything else asks no budget question', async () => {
    const run = await seedRun(database, alpha, { status: 'waiting', waiting_on: 'person' });
    expect(await budgetQuestion(database, run)).toEqual({ ok: true, value: undefined });
    expect(await openQuestion(database, run)).toEqual({ ok: true, value: null });
  });
});

describe('budgetAnswer', () => {
  test('continue adds the recommended money, stop stops, and anything else is refused', async () => {
    const { run } = await budgetStopped(alpha);
    const asked = await budgetQuestion(database, run);
    if (!asked.ok || asked.value === undefined) throw new Error('the budget question was not read');
    expect(budgetAnswer(asked.value, 'continue')).toEqual({
      ok: true,
      value: { payload: { decision: 'continue', addMicroUsd: 2_000_000 }, dedupeKey: 'budget:1' },
    });
    expect(budgetAnswer(asked.value, 'stop')).toEqual({
      ok: true,
      value: { payload: { decision: 'stop' }, dedupeKey: 'budget:1' },
    });
    const refused = budgetAnswer(asked.value, undefined);
    expect(refused.ok ? undefined : refused.error.code).toBe('error_answer_unreadable');
  });
});
