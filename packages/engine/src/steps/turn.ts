import {
  err,
  ok,
  problem,
  type Problem,
  type ProviderError,
  type Result,
  type SessionId,
} from '@edgar/core';
import { jsonb, type DatabaseFailure, type DatabaseTransaction } from '@edgar/database';
import {
  writeEvent,
  type SessionHandle,
  type TranscriptTarget,
  type TurnOutcome,
} from '@edgar/runtime';
import { sql } from 'kysely';
import { errors } from '../error';
import { decide, isCancelled } from '../machine/decide';
import { commit } from '../store/guard';
import type { AgentStep } from './define';
import {
  backOff,
  requeuesOf,
  cancelHeld,
  commitBase,
  failStep,
  outputJson,
  type Execution,
  type StepOutcome,
  type StepRow,
} from './settle';
import { askBudget } from './budget';
import type { Answered } from './port';
import type { Resumed } from './resume';

/** What a resumed session is told when its turn ended without a reply. */
export const replyAgainText =
  'Your last turn ended without a reply. Give your final reply to the task now, in the form the task asks for.';

/** How a turn ended, with the text of the model's last reply. */
interface Ended {
  readonly outcome: TurnOutcome;
  readonly failure: ProviderError | undefined;
  readonly text: string;
}

/**
 * Plays one turn, journaling every event as it arrives; a journal write that fails leaves the step running, so recovery resumes the session.
 * @param target Where the transcript goes.
 * @param handle The session.
 * @param message The turn's message.
 * @param signal Cancels the turn.
 * @returns How the turn ended and the model's last reply, or the database failure.
 */
async function playTurn(
  target: TranscriptTarget,
  handle: SessionHandle,
  message: string,
  signal: AbortSignal,
): Promise<Result<Ended, Problem | DatabaseFailure>> {
  const state: { text: string; ended: Ended | undefined } = { text: '', ended: undefined };
  for await (const event of handle.turn({ message, context: '' }, signal)) {
    const written = await writeEvent(target, event);
    if (!written.ok) return written;
    if (event.type === 'tool.requested' || event.type === 'tool.result') state.text = '';
    if (event.type === 'model.text') state.text += event.text;
    if (event.type === 'turn.ended')
      state.ended = { outcome: event.outcome, failure: event.failure, text: state.text };
  }
  return ok(state.ended ?? { outcome: 'failed', failure: undefined, text: state.text });
}

/**
 * Plays the turn; a resumed session whose turn completed without a reply, as a model can after the interruption notice, is asked once more in the same conversation, so the work before the interruption is kept.
 * @param target Where the transcript goes.
 * @param handle The session.
 * @param message The turn's message.
 * @param resumed The interrupted session, if any.
 * @param signal Cancels the turn.
 * @returns How the last turn ended and the model's last reply, or the database failure.
 */
export async function playAnswered(
  target: TranscriptTarget,
  handle: SessionHandle,
  message: string,
  resumed: Resumed | undefined,
  signal: AbortSignal,
): Promise<Result<Ended, Problem | DatabaseFailure>> {
  const ended = await playTurn(target, handle, message, signal);
  if (
    !ended.ok ||
    resumed === undefined ||
    ended.value.outcome !== 'completed' ||
    ended.value.text.trim() !== ''
  )
    return ended;
  return playTurn(target, handle, replyAgainText, signal);
}

/**
 * Closes a session row with how its last turn ended and the model that answered it, which is the fallback when the primary did not answer.
 * @param open The transaction.
 * @param id The session.
 * @param outcome The turn outcome.
 * @param model The model that answered.
 * @returns Once the row is closed.
 */
async function closeSession(
  open: DatabaseTransaction,
  id: SessionId,
  outcome: TurnOutcome,
  model: string,
): Promise<void> {
  await open
    .updateTable('sessions')
    .set({ status: 'closed', outcome, model, closed_at: sql<Date>`now()` })
    .where('id', '=', id)
    .execute();
}

/**
 * Settles the step from how its turn ended: completed succeeds with the reply and the model that answered, budget_stopped asks a person, a runtime failure retries or fails, a cancel cancels the run, anything else fails it.
 * @param open The transaction.
 * @param execution The execution.
 * @param step The definition, the running step row at its current attempt, its session, and the model that answered it.
 * @param ended How the turn ended.
 * @returns Where the step and run ended up, or the refusal that rolls back.
 */
export async function settleTurn(
  open: DatabaseTransaction,
  execution: Execution,
  step: {
    readonly definition: AgentStep<unknown, unknown>;
    readonly row: StepRow;
    readonly session: SessionId;
    readonly answered: Answered;
  },
  ended: Ended,
): Promise<Result<StepOutcome, Problem>> {
  const { definition, row, session } = step;
  if (ended.outcome === 'failed' && ended.failure !== undefined)
    return retryOrFail(open, execution, step, ended.failure);
  if (ended.outcome === 'budget_stopped') {
    const money = await open
      .selectFrom('runs')
      .select(['budget_micro_usd', 'spent_micro_usd'])
      .where('id', '=', execution.fence.runId)
      .executeTakeFirstOrThrow();
    return askBudget(open, execution, row, {
      cap: money.budget_micro_usd,
      spent: money.spent_micro_usd,
    });
  }
  await closeSession(open, session, ended.outcome, step.answered.model);
  if (ended.outcome === 'cancelled' && isCancelled(execution.signal))
    return cancelHeld(open, execution);
  const output =
    ended.outcome === 'completed'
      ? outputJson(definition.output, definition.name, { text: ended.text, ...step.answered })
      : undefined;
  if (output?.ok === true) {
    const succeeded = await commit(open, {
      ...commitBase(execution),
      run: { from: 'running' },
      step: { id: row.id, from: 'running', to: 'succeeded', set: { output: jsonb(output.value) } },
      event: { type: 'step_succeeded', data: { session } },
      unlessCancelled: true,
    });
    return succeeded.ok ? ok({ step: 'succeeded', run: 'running' }) : succeeded;
  }
  const failure =
    output?.ok === false
      ? output.error
      : (ended.failure ??
        problem(errors, 'error_agent_ended', { step: definition.name, outcome: ended.outcome }));
  return failStep(open, execution, { id: row.id, from: 'running' }, failure);
}

/**
 * Retries a turn whose runtime failure is temporary within the step's attempts, after a backoff, keeping the session open so the next attempt resumes it; an outage requeues without spending an attempt until the deadline, and a rate limit waits out its reset the same way; a permanent or exhausted failure closes the session and fails the step.
 * @param open The transaction.
 * @param execution The execution.
 * @param step The definition, the running step row at its current attempt, its session, and the model that answered it.
 * @param failure The runtime failure the turn ended with.
 * @returns Where the step and run ended up, or the refusal that rolls back.
 */
async function retryOrFail(
  open: DatabaseTransaction,
  execution: Execution,
  step: {
    readonly definition: AgentStep<unknown, unknown>;
    readonly row: StepRow;
    readonly session: SessionId;
    readonly answered: Answered;
  },
  failure: ProviderError,
): Promise<Result<StepOutcome, Problem>> {
  const { definition, row, session } = step;
  const requeues = await requeuesOf(open, execution.fence.runId, row.id);
  const decision = decide(
    {
      delivery: 'idempotent',
      attempt: row.attempt,
      requeues: requeues.outages,
      outageWaited: requeues.outageWaited,
      outageSince: requeues.outageSince,
      outageTries: requeues.outageTries,
      rateLimited: requeues.rateLimits,
      retry: definition.retry,
      deadline: execution.deadline,
    },
    err(failure),
    { signal: execution.signal, now: new Date(), random: execution.random },
  );
  switch (decision.do) {
    case 'retry':
    case 'requeue':
      return backOff(open, execution, row, decision);
    case 'cancel':
      await closeSession(open, session, 'cancelled', step.answered.model);
      return cancelHeld(open, execution);
    case 'fail':
      await closeSession(open, session, 'failed', step.answered.model);
      return failStep(open, execution, { id: row.id, from: 'running' }, decision.failure);
    case 'succeed':
    case 'lookup':
      throw new Error(`a failed turn of step ${row.id} cannot ${decision.do}`);
    default:
      decision satisfies never;
      throw new Error('unreachable');
  }
}
