import {
  err,
  microUsd,
  ok,
  problem,
  sessionId as sessionIdSchema,
  type MicroUsd,
  type Problem,
  type ProviderError,
  type Result,
  type RunId,
  type SessionId,
  type StepId,
} from '@edgar/core';
import {
  jsonb,
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import {
  writeEvent,
  type Redact,
  type RuntimeName,
  type SessionHandle,
  type TranscriptTarget,
  type TurnOutcome,
  type Usage,
} from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { canStart } from '../budget/budget';
import { recordUsage } from '../budget/usage';
import { errors } from '../error';
import { decide, interruption, isCancelled } from '../machine/decide';
import type { StepStatus } from '../machine/step';
import { commit, type FailureFacts } from '../store/guard';
import { leaseLost } from '../store/leases';
import { consumeSignal } from '../store/signals';
import type { AgentStep } from './define';
import {
  backOff,
  outageRequeues,
  cancelHeld,
  commitBase,
  failStep,
  leave,
  outputJson,
  type Execution,
  type StepOutcome,
  type StepRow,
} from './settle';

/** The fixed answer to a tool call a crash cut off. */
export const outcomeUnknownText = 'this call may have partly run; check before repeating it';

/** What a resumed session is told when its turn ended without a reply. */
export const replyAgainText =
  'Your last turn ended without a reply. Give your final reply to the task now, in the form the task asks for.';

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

/** What an agent step asks the host to open: one runtime session of an agent, its run's remaining budget as the hard cap; `step` is the step's name, which the project's `[stages]` may give a timeout; `timeoutMinutes` is that timeout as the run's settings kept it, absent for a run that kept none, so the host reads the project file; `resume` continues the session a crash, a budget stop or a retry left open. */
export interface AgentRequest {
  readonly runId: RunId;
  readonly stepId: StepId;
  readonly step: string;
  readonly sessionId: SessionId;
  readonly agent: string;
  readonly timeoutMinutes?: number;
  readonly capMicroUsd: MicroUsd;
  readonly deadline: Date;
  readonly resume: boolean;
  readonly record: (
    requestKey: string,
    usage: Usage,
  ) => Promise<Result<{ readonly spent: MicroUsd }, Problem | DatabaseFailure>>;
}

/** The model that answered a session, and whether it is the agent's fallback model. */
export interface Answered {
  readonly model: string;
  readonly fallback: boolean;
}

/** An opened session, what its row pins, where its transcript goes, and the model that answered it so far. */
export interface OpenedSession {
  readonly runtime: RuntimeName;
  readonly resumes: boolean;
  readonly model: string;
  readonly prefixSha256: string;
  readonly definitionSha256: string;
  readonly handle: SessionHandle;
  readonly runFolder: string;
  readonly redact: Redact;
  readonly answered: () => Answered;
}

/** How the engine reaches the runtimes: the host builds the session spec, guard, slot and proxy token of each request. */
export interface AgentPort {
  readonly open: (
    request: AgentRequest,
    signal: AbortSignal,
  ) => Promise<Result<OpenedSession, ProviderError>>;
}

/** A tool call the transcript shows requested and never answered. */
interface Unanswered {
  readonly callId: string;
  readonly tool: string;
  readonly idempotent: boolean;
}

/** The open session of a step a crash or a budget stop interrupted, and whether the runtime may have kept its conversation: the model said something or asked for a tool, or a turn ended other than cancelled. */
interface Resumed {
  readonly id: SessionId;
  readonly unanswered: readonly Unanswered[];
  readonly kept: boolean;
}

/** A resumed session whose conversation the runtime no longer has, and the step row it left running, so a new session takes the task. */
interface Lost {
  readonly lost: SessionId;
  readonly row: StepRow;
}

/** How a turn ended, with the text of the model's last reply. */
interface Ended {
  readonly outcome: TurnOutcome;
  readonly failure: ProviderError | undefined;
  readonly text: string;
}

const requested = z.object({ callId: z.string(), tool: z.string(), idempotent: z.boolean() });
const answered = z.object({ callId: z.string() });
const cancelledTurn = z.object({ outcome: z.literal('cancelled') });

/**
 * Narrows the state of a step the executor hands to an agent run.
 * @param status The step row's state.
 * @returns The state, one an agent step runs from.
 */
function live(status: StepStatus): 'pending' | 'running' | 'unknown' | 'waiting' {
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
async function askBudget(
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
 * Applies a kept budget answer, then checks the budget: the remaining money is the session's hard cap; a stop fails the step, a spent budget asks a person, a passed deadline fails the run.
 * @param open The transaction.
 * @param execution The execution.
 * @param row The step row.
 * @returns The remaining money, or where the step and run ended up, or a refusal.
 */
async function budgetGate(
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
  const kept = await consumeSignal(open, { runId, name: budgetSignal, stepId: row.id });
  const answer = kept === undefined ? undefined : BudgetAnswer.safeParse(kept.payload);
  const money = { cap: run.budget_micro_usd, spent: run.spent_micro_usd };
  const settled = (result: Result<StepOutcome, Problem>) =>
    result.ok ? ok({ outcome: result.value }) : result;
  if (answer?.success === true && answer.data.decision === 'stop')
    return settled(
      await failStep(
        open,
        execution,
        { id: row.id, from: live(row.status) },
        problem(errors, 'error_run_budget_spent', { cap: money.cap }),
      ),
    );
  if (kept !== undefined && answer?.success === true && answer.data.decision === 'continue') {
    const raised = await raiseCap(open, execution, {
      signal: kept.signalId,
      cap: money.cap + answer.data.addMicroUsd,
      added: answer.data.addMicroUsd,
    });
    if (!raised.ok) return raised;
    money.cap += answer.data.addMicroUsd;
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

/**
 * Lists the tool calls a transcript requested and never answered.
 * @param events The session's tool events in order.
 * @returns The unanswered calls.
 */
function unansweredCalls(
  events: readonly { readonly type: string; readonly data: unknown }[],
): readonly Unanswered[] {
  const results = new Set(
    events.flatMap((event) => {
      const parsed = event.type === 'tool.result' ? answered.safeParse(event.data) : undefined;
      return parsed?.success === true ? [parsed.data.callId] : [];
    }),
  );
  return events.flatMap((event) => {
    const parsed = event.type === 'tool.requested' ? requested.safeParse(event.data) : undefined;
    return parsed?.success === true && !results.has(parsed.data.callId) ? [parsed.data] : [];
  });
}

/**
 * Reads the open session of a step, the calls its transcript left unanswered, and whether the runtime may have kept its conversation; a session whose every turn a stop cancelled before the model said anything may have none.
 * @param database The typed database.
 * @param stepId The step.
 * @returns The session to resume, undefined for a first run, or the database failure.
 */
async function resumedSession(
  database: Database,
  stepId: StepId,
): Promise<Result<Resumed | undefined, DatabaseFailure>> {
  return read(database, async (reader) => {
    const session = await reader
      .selectFrom('sessions')
      .select('id')
      .where('step_id', '=', stepId)
      .where('status', '=', 'open')
      .orderBy('opened_at', 'desc')
      .executeTakeFirst();
    if (session === undefined) return undefined;
    const events = await reader
      .selectFrom('session_events')
      .select(['type', 'data'])
      .where('session_id', '=', session.id)
      .where('type', 'in', ['tool.requested', 'tool.result', 'model.text', 'turn.ended'])
      .orderBy('n')
      .execute();
    return {
      id: sessionIdSchema.parse(session.id),
      unanswered: unansweredCalls(events),
      kept: events.some(
        (event) => event.type !== 'turn.ended' || !cancelledTurn.safeParse(event.data).success,
      ),
    };
  });
}

/** A session the step opens or reopens: its id, the opened runtime, whether it resumes, and its hard cap. */
interface StartedSession {
  readonly id: SessionId;
  readonly opened: OpenedSession;
  readonly resumed: boolean;
  readonly cap: MicroUsd;
}

/**
 * Starts the step under the fence and opens its session row, or reopens the session a crash or a budget stop left, with the new cap.
 * @param open The transaction.
 * @param execution The execution.
 * @param row The step row.
 * @param session The session.
 * @param replaces The silent session a new one replaces, which is closed.
 * @returns The step row, running at its current attempt, or the refusal that rolls back.
 */
async function startSession(
  open: DatabaseTransaction,
  execution: Execution,
  row: StepRow,
  session: StartedSession,
  replaces: SessionId | undefined,
): Promise<Result<StepRow, Problem>> {
  const started = await commit(open, {
    ...commitBase(execution),
    run: { from: 'running' },
    ...(row.status === 'pending'
      ? {
          step: {
            id: row.id,
            from: 'pending',
            to: 'running',
            set: { attempt: row.attempt + 1, started_at: sql<Date>`now()` },
          },
        }
      : {}),
    event: { type: 'step_started', data: { session: session.id, resumed: session.resumed } },
    unlessCancelled: true,
  });
  if (!started.ok) return started;
  await writeSession(open, execution, row, session, replaces);
  const attempt = row.status === 'pending' ? row.attempt + 1 : row.attempt;
  return ok({ ...row, status: 'running', attempt });
}

/**
 * Writes the step's session row: closes the silent session a new one replaces, then raises a resumed session's cap or inserts the new session.
 * @param open The transaction.
 * @param execution The execution.
 * @param row The step row.
 * @param session The session.
 * @param replaces The silent session a new one replaces.
 * @returns Once written.
 */
async function writeSession(
  open: DatabaseTransaction,
  execution: Execution,
  row: StepRow,
  session: StartedSession,
  replaces: SessionId | undefined,
): Promise<void> {
  if (replaces !== undefined)
    await open
      .updateTable('sessions')
      .set({ status: 'closed', outcome: 'cancelled', closed_at: sql<Date>`now()` })
      .where('id', '=', replaces)
      .execute();
  const opened = session.opened;
  await (session.resumed
    ? open
        .updateTable('sessions')
        .set({ cap_micro_usd: session.cap })
        .where('id', '=', session.id)
        .execute()
    : open
        .insertInto('sessions')
        .values({
          id: session.id,
          run_id: execution.fence.runId,
          step_id: row.id,
          runtime: opened.runtime,
          model: opened.model,
          prefix_sha256: Buffer.from(opened.prefixSha256, 'hex'),
          definition_sha256: Buffer.from(opened.definitionSha256, 'hex'),
          cap_micro_usd: session.cap,
        })
        .execute());
}

/**
 * Builds the turn's message: the task on a first run; after an interruption, every unanswered call, an idempotent one to run again, any other with the fixed outcome-unknown text, and the task again when the runtime cannot resume.
 * @param prompt The task's prompt.
 * @param resumed The interrupted session, if any.
 * @param resumes Whether the runtime keeps the conversation.
 * @returns The message.
 */
function turnMessage(prompt: string, resumed: Resumed | undefined, resumes: boolean): string {
  if (resumed === undefined) return prompt;
  const calls = resumed.unanswered.map((call) =>
    call.idempotent
      ? `- ${call.tool} (${call.callId}): interrupted before its result; run it again if you still need it.`
      : `- ${call.tool} (${call.callId}): ${outcomeUnknownText}.`,
  );
  const notice = ['The session was interrupted.', ...calls, 'Continue the task.'].join('\n');
  return resumes ? notice : `${prompt}\n\n${notice}`;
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
async function playAnswered(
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
async function settleTurn(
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
 * Retries a turn whose runtime failure is temporary within the step's attempts, after a backoff, keeping the session open so the next attempt resumes it; an outage requeues without spending an attempt until the deadline; a permanent or exhausted failure closes the session and fails the step.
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
  const decision = decide(
    {
      delivery: 'idempotent',
      attempt: row.attempt,
      requeues: await outageRequeues(open, execution.fence.runId, row.id),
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

/**
 * Fails the step and its run in a transaction of its own.
 * @param execution The execution.
 * @param row The step row.
 * @param failure What went wrong.
 * @returns The failed outcome, or the refusal.
 */
function failNow(
  execution: Execution,
  row: StepRow,
  failure: FailureFacts,
): Promise<Result<StepOutcome, Problem>> {
  return transaction(execution.database, (open) =>
    failStep(open, execution, { id: row.id, from: live(row.status) }, failure),
  );
}

/**
 * Answers each unanswered call that is not idempotent with the fixed outcome-unknown text; an idempotent one is left for the model to run again.
 * @param target Where the transcript goes.
 * @param unanswered The calls the interrupted turn left unanswered.
 * @returns Nothing, or the database failure.
 */
async function answerUnknown(
  target: TranscriptTarget,
  unanswered: readonly Unanswered[],
): Promise<Result<void, Problem | DatabaseFailure>> {
  for (const call of unanswered.filter((entry) => !entry.idempotent)) {
    const written = await writeEvent(
      target,
      { type: 'tool.result', callId: call.callId, status: 'outcome_unknown', artifact: null },
      outcomeUnknownText,
    );
    if (!written.ok) return written;
  }
  return ok(undefined);
}

/** What a session is opened for: the step's definition, the agent and timeout its task names, the step row, the remaining money and the session to resume. */
interface SessionStep {
  readonly definition: AgentStep<unknown, unknown>;
  readonly agent: string;
  readonly timeoutMinutes: number | undefined;
  readonly row: StepRow;
  readonly remaining: MicroUsd;
  readonly resumed: Resumed | undefined;
}

/**
 * Builds what the step asks the host to open: its session under the remaining money as the hard cap, resumed when one is left open, with usage recorded under the fence as the proxy meters it.
 * @param execution The execution.
 * @param step The step the session is opened for.
 * @param id The session id.
 * @returns The request.
 */
function sessionRequest(execution: Execution, step: SessionStep, id: SessionId): AgentRequest {
  const { database, fence } = execution;
  return {
    runId: fence.runId,
    stepId: step.row.id,
    step: step.definition.name,
    sessionId: id,
    agent: step.agent,
    ...(step.timeoutMinutes === undefined ? {} : { timeoutMinutes: step.timeoutMinutes }),
    capMicroUsd: step.remaining,
    deadline: execution.deadline,
    resume: step.resumed !== undefined,
    record: (requestKey, usage) =>
      transaction(database, (open) =>
        recordUsage(open, fence, { sessionId: id, requestKey, usage }),
      ),
  };
}

/**
 * Opens the step's session under its hard cap, starts or reopens its row, answers the calls a crash cut off, plays one turn and settles the step; a turn a shutdown or a lost lease stopped records nothing, so its session stays open and the next holder resumes it.
 * @param execution The execution.
 * @param step The definition, the step row, the port, the task's prompt, agent and timeout, the remaining money, the session to resume, and the silent session a new one replaces.
 * @returns Where the step and run ended up, the session whose conversation the runtime lost on its resume, with the running step row, or a refusal or database failure.
 */
async function runSession(
  execution: Execution,
  step: SessionStep & {
    readonly port: AgentPort;
    readonly prompt: string;
    readonly replaces: SessionId | undefined;
  },
): Promise<Result<StepOutcome | Lost, Problem>> {
  const { definition, row, resumed, remaining } = step;
  const { database, fence } = execution;
  const id = resumed?.id ?? sessionIdSchema.parse(crypto.randomUUID());
  const opened = await step.port.open(sessionRequest(execution, step, id), execution.signal);
  if (!opened.ok)
    return interruption(execution.signal) === 'hand_back'
      ? err(leaseLost(fence))
      : failNow(execution, row, opened.error);
  await using handle = opened.value.handle;
  const session = { id, opened: opened.value, resumed: resumed !== undefined, cap: remaining };
  const started = await transaction(database, (open) =>
    startSession(open, execution, row, session, step.replaces),
  );
  if (!started.ok) return started;
  const target = {
    database,
    sessionId: id,
    runId: fence.runId,
    stepId: row.id,
    runFolder: opened.value.runFolder,
    redact: opened.value.redact,
  };
  const answered = await answerUnknown(target, resumed?.unanswered ?? []);
  if (!answered.ok) return answered;
  const message = turnMessage(step.prompt, resumed, opened.value.resumes);
  const ended = await playAnswered(target, handle, message, resumed, execution.signal);
  if (!ended.ok) return ended;
  if (interruption(execution.signal) === 'hand_back') return err(leaseLost(fence));
  if (resumed !== undefined && ended.value.failure?.code === 'error_runtime_conversation_lost')
    return ok({ lost: id, row: started.value });
  return await transaction(database, (open) =>
    settleTurn(
      open,
      execution,
      { definition, row: started.value, session: id, answered: opened.value.answered() },
      ended.value,
    ),
  );
}

/**
 * Runs an agent step through the runtime port: the budget is checked first and the remaining money is the session's hard cap; usage is recorded under the fence as the proxy meters it; a crash leaves the step running and the next run resumes the session, unless a stop cancelled its every turn before the model said anything, or the runtime answers the resume that it no longer has the conversation, when a new session takes the task; the step's output is `{ text }`, the model's last reply.
 * @param execution The execution; it must carry the runtime port.
 * @param definition The step definition.
 * @param row The step row, pending or running.
 * @returns Where the step and run ended up, or a refusal or database failure that tells the holder to stop or try again.
 */
export async function runAgent(
  execution: Execution,
  definition: AgentStep<unknown, unknown>,
  row: StepRow,
): Promise<Result<StepOutcome, Problem>> {
  const port = execution.agents;
  if (port === undefined)
    throw new Error(`agent step ${definition.name} needs an engine given the runtime port`);
  const input = definition.input.safeParse(row.input);
  if (!input.success)
    return failNow(
      execution,
      row,
      problem(errors, 'error_step_input_invalid', { step: definition.name }),
    );
  const gate = await transaction(execution.database, (open) => budgetGate(open, execution, row));
  if (!gate.ok) return gate;
  if ('outcome' in gate.value) return ok(gate.value.outcome);
  const resumed = await resumedSession(execution.database, row.id);
  if (!resumed.ok) return resumed;
  const silent = resumed.value?.kept === false ? resumed.value.id : undefined;
  const made = definition.task(input.data);
  const task = {
    definition,
    port,
    prompt: made.prompt,
    agent: made.agent ?? definition.agent,
    timeoutMinutes: made.timeoutMinutes,
  };
  const played = await runSession(execution, {
    ...task,
    row,
    remaining: gate.value.remaining,
    resumed: silent === undefined ? resumed.value : undefined,
    replaces: silent,
  });
  if (!played.ok) return played;
  if (!('lost' in played.value)) return ok(played.value);
  const { lost, row: running } = played.value;
  const again = await runSession(execution, {
    ...task,
    row: running,
    remaining: gate.value.remaining,
    resumed: undefined,
    replaces: lost,
  });
  if (!again.ok) return again;
  if ('lost' in again.value)
    throw new Error(`a new session of step ${row.id} cannot lose a conversation it never resumed`);
  return ok(again.value);
}
