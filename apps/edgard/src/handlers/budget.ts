import type { OpenQuestion } from '@edgar/contracts';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { read, type Database, type JsonValue } from '@edgar/database';
import { budgetSignal } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { cents } from './format';

/** The budget question a run waits on: the agent step its money ran out in, the stop that asked, what was spent and capped, and the money a "continue" adds. */
export interface BudgetQuestion {
  readonly stepId: string;
  readonly stop: number;
  readonly spentMicroUsd: number;
  readonly capMicroUsd: number;
  readonly addMicroUsd: number;
}

/** What a budget stop journals, as far as the question reads it. */
const BudgetStop = z.object({
  capMicroUsd: z.number().int().min(0),
  spentMicroUsd: z.number().int().min(0),
  question: z.object({ recommendedAddMicroUsd: z.number().int() }),
});

/**
 * Writes micro-dollars as dollars, rounded down to the cent.
 * @param micro The micro-dollars.
 * @returns The dollars, such as $1.23.
 */
function dollars(micro: number): string {
  return `$${(cents(micro) / 100).toFixed(2)}`;
}

/**
 * Reads the budget question a run waits on: the run waits on a person at the budget signal, in an agent step that is still open, after a budget stop. A "continue" adds the stop's recommended money, or the run's cap when that is not above zero.
 * @param database The database or the open transaction.
 * @param runId The run.
 * @returns The question, undefined when the run waits on no budget question, or the database failure.
 */
export async function budgetQuestion(
  database: Database,
  runId: string,
): Promise<Result<BudgetQuestion | undefined, Problem>> {
  const found = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .innerJoin('steps', 'steps.run_id', 'runs.id')
      .innerJoin('step_events', 'step_events.run_id', 'runs.id')
      .select(['steps.id as stepId', 'step_events.n', 'step_events.data'])
      .where('runs.id', '=', runId)
      .where('runs.status', '=', 'waiting')
      .where('runs.waiting_on', '=', 'person')
      .where('runs.wait_signal', '=', budgetSignal)
      .where('steps.kind', '=', 'agent')
      .where('steps.status', 'in', ['running', 'waiting'])
      .where('step_events.type', '=', 'budget_stop')
      .orderBy('step_events.n', 'desc')
      .orderBy('steps.seq', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!found.ok) return found;
  const stop = BudgetStop.safeParse(found.value?.data);
  if (found.value === undefined || !stop.success) return ok(undefined);
  const { capMicroUsd, spentMicroUsd, question } = stop.data;
  const add = question.recommendedAddMicroUsd > 0 ? question.recommendedAddMicroUsd : capMicroUsd;
  return ok({
    stepId: found.value.stepId,
    stop: found.value.n,
    spentMicroUsd,
    capMicroUsd,
    addMicroUsd: Math.max(add, 1),
  });
}

/**
 * Shows a budget question as an open question: what was spent of the cap, and the choice to continue with more or stop.
 * @param asked The budget question.
 * @returns The open question, keyed by the step the money ran out in.
 */
export function budgetOpenQuestion(asked: BudgetQuestion): z.output<typeof OpenQuestion> {
  return {
    questionId: asked.stepId,
    prompt: `This run spent ${dollars(asked.spentMicroUsd)} of its ${dollars(asked.capMicroUsd)} budget. Continue with ${dollars(asked.addMicroUsd)} more, or stop?`,
    options: [
      { optionId: 'continue', label: `Continue with ${dollars(asked.addMicroUsd)} more` },
      { optionId: 'stop', label: 'Stop' },
    ],
    recommendation: 'continue',
  };
}

/**
 * Turns an answer to a budget question into the signal the budget gate reads, kept once per budget stop.
 * @param asked The budget question.
 * @param optionId The chosen option.
 * @returns The payload and its dedupe key, or error_answer_unreadable naming the options.
 */
export function budgetAnswer(
  asked: BudgetQuestion,
  optionId: string | undefined,
): Result<{ readonly payload: JsonValue; readonly dedupeKey: string }, Problem> {
  const dedupeKey = `budget:${asked.stop}`;
  if (optionId === 'continue')
    return ok({ payload: { decision: 'continue', addMicroUsd: asked.addMicroUsd }, dedupeKey });
  if (optionId === 'stop') return ok({ payload: { decision: 'stop' }, dedupeKey });
  const options = budgetOpenQuestion(asked)
    .options.map((option) => `"${option.label}"`)
    .join(', ');
  return err(problem(errors, 'error_answer_unreadable', { question: asked.stepId, options }));
}
