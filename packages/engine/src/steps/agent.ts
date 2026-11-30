import {
  err,
  ok,
  problem,
  sessionId as sessionIdSchema,
  type MicroUsd,
  type Problem,
  type Result,
  type SessionId,
} from '@edgar/core';
import { transaction } from '@edgar/database';
import { recordUsage } from '../budget/usage';
import { errors } from '../error';
import { interruption } from '../machine/decide';
import type { FailureFacts } from '../store/guard';
import { leaseLost } from '../store/leases';
import type { AgentStep } from './define';
import { failStep, type Execution, type StepOutcome, type StepRow } from './settle';
import { budgetGate, live } from './budget';
import type { AgentPort, AgentRequest } from './port';
import {
  answerUnknown,
  type Lost,
  outcomeUnknownText,
  type Resumed,
  resumedSession,
} from './resume';
import { startSession } from './session';
import { playAnswered, settleTurn } from './turn';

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
