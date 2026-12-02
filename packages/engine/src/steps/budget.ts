import {
  microUsd,
  ok,
  problem,
  type MicroUsd,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { canStart } from '../budget/budget';
import { errors } from '../error';
import type { StepStatus } from '../machine/step';
import { commit } from '../store/guard';
import { consumeSignal, tellAnswered } from '../store/signals';
import {
  commitBase,
  failStep,
  leave,
  type Execution,
  type StepOutcome,
  type StepRow,
} from './settle';

/** The signal name a person's answer to a budget question arrives on. */
export const budgetSignal = 'budget';

/** A person's answer to a budget question: continue with more money, or stop. */
export const BudgetAnswer = z.discriminatedUnion('decision', [
  z.strictObject({
    decision: z.literal('continue'),
    addMicroUsd: microUsd.refine((value) => value > 0),
  }),
  z.strictObject({ decision: z.literal('stop') }),
]);

/**
 * Narrows the state of a step the executor hands to an agent run.
 * @param status The step row's state.
 * @returns The state, one an agent step runs from.
 */
export function live(status: StepStatus): 'pending' | 'running' | 'unknown' | 'waiting' {
  if (status === 'pending' || status === 'running' || status === 'unknown' || status === 'waiting')
    return status;
  throw new Error(`an agent step in ${status} does not run`);
}

/**
 * Leaves the run waiting on a person who decides to continue with more money or stop; the session stays open, so the answer resumes it; the recommended increment is the run's original cap, its cap less what earlier answers added.
 * @param open The transaction.
 * @param execution The execution.
 * @param row The step row.
 * @param money The run's cap and spend.
 * @returns The waiting outcome, or the refusal that rolls back.
 */
export async function askBudget(
  open: DatabaseTransaction,
  execution: Execution,
  row: StepRow,
  money: { readonly cap: number; readonly spent: number },
): Promise<Result<StepOutcome, Problem>> {
  const raised = await open
    .selectFrom('step_events')
    .select(sql<string>`coalesce(sum((data->>'addMicroUsd')::bigint), 0)::text`.as('added'))
    .where('run_id', '=', execution.fence.runId)
    .where('type', '=', 'signal_consumed')
    .executeTakeFirstOrThrow();
  const question = {
    text: `The run spent ${money.spent} of its ${money.cap} micro-dollars. Continue with more, or stop?`,
    options: ['continue', 'stop'],
    recommended: 'continue',
    recommendedAddMicroUsd: money.cap - Number(raised.added),
    signal: budgetSignal,
  };
  const left = await leave(open, execution, {
    ...commitBase(execution),
    run: {
      from: 'running',
      to: 'waiting',
      set: { waiting_on: 'person', wait_signal: budgetSignal, wake_at: sql<Date>`deadline_at` },
    },
    event: {
      type: 'budget_stop',
      data: { capMicroUsd: money.cap, spentMicroUsd: money.spent, question },
    },
    unlessCancelled: true,
  });
  return left.ok ? ok({ step: row.status, run: 'waiting' }) : left;
}

/**
 * Raises the run's cap by what a person's answer added, under the fence, journaling the consumed answer.
 * @param open The transaction.
 * @param execution The execution.
 * @param raise The answer's signal, the new cap and the money added.
 * @returns Nothing, or the refusal that rolls back.
 */
async function raiseCap(
  open: DatabaseTransaction,
  execution: Execution,
  raise: { readonly signal: string; readonly cap: number; readonly added: number },
): Promise<Result<void, Problem>> {
  const raised = await commit(open, {
    ...commitBase(execution),
    run: { from: 'running', set: { budget_micro_usd: raise.cap } },
    event: { type: 'signal_consumed', data: { signal: raise.signal, addMicroUsd: raise.added } },
  });
  return raised.ok ? ok(undefined) : raised;
}

/**
 * Takes the kept budget answer, if it can be read, and tells the question's thread who gave it.
 * @param open The transaction, which holds the run's lock.
 * @param run The run.
 * @param row The step row.
 * @returns The answer and its signal, or undefined when none that reads is kept.
 */
async function takenAnswer(
  open: DatabaseTransaction,
  run: RunId,
  row: StepRow,
): Promise<
  { readonly signalId: string; readonly answer: z.infer<typeof BudgetAnswer> } | undefined
> {
  const kept = await consumeSignal(open, { runId: run, name: budgetSignal, stepId: row.id });
  const read = BudgetAnswer.safeParse(kept?.payload);
  if (kept === undefined || !read.success) return undefined;
  await tellAnswered(open, run, kept);
  return { signalId: kept.signalId, answer: read.data };
}

/**
 * Applies a kept budget answer, then checks the budget: the remaining money is the session's hard cap; a stop fails the step, a spent budget asks a person, a passed deadline fails the run.
 * @param open The transaction.
 * @param execution The execution.
 * @param row The step row.
 * @returns The remaining money, or where the step and run ended up, or a refusal.
 */
export async function budgetGate(
  open: DatabaseTransaction,
  execution: Execution,
  row: StepRow,
): Promise<Result<{ readonly remaining: MicroUsd } | { readonly outcome: StepOutcome }, Problem>> {
  const runId = execution.fence.runId;
  const run = await open
    .selectFrom('runs')
    .select(['budget_micro_usd', 'spent_micro_usd', 'deadline_at'])
    .where('id', '=', runId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  const taken = await takenAnswer(open, runId, row);
  const money = { cap: run.budget_micro_usd, spent: run.spent_micro_usd };
  const settled = (result: Result<StepOutcome, Problem>) =>
    result.ok ? ok({ outcome: result.value }) : result;
  if (taken?.answer.decision === 'stop')
    return settled(
      await failStep(
        open,
        execution,
        { id: row.id, from: live(row.status) },
        problem(errors, 'error_run_budget_spent'),
      ),
    );
  if (taken?.answer.decision === 'continue') {
    const raised = await raiseCap(open, execution, {
      signal: taken.signalId,
      cap: money.cap + taken.answer.addMicroUsd,
      added: taken.answer.addMicroUsd,
    });
    if (!raised.ok) return raised;
    money.cap += taken.answer.addMicroUsd;
  }
  const checked = canStart(
    {
      cap: microUsd.parse(money.cap),
      spent: microUsd.parse(money.spent),
      deadline: run.deadline_at,
    },
    new Date(),
  );
  if (checked.ok) return ok(checked.value);
  if (checked.error.code === 'error_run_deadline_passed')
    return settled(
      await failStep(open, execution, { id: row.id, from: live(row.status) }, checked.error),
    );
  return settled(await askBudget(open, execution, row, money));
}
