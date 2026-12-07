import {
  describeThrown,
  err,
  ok,
  problem,
  type CallFailure,
  type Progress,
  type CallKey,
  type Problem,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import { jsonb, type Database, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { tellCancelled, tellEnded, type Ending } from '../delivery/endings';
import type { RunPage } from '../delivery/notify';
import { errors } from '../error';
import { movesDeadline } from '../machine/decide';
import { moved } from '../scheduler/wake';
import type { RunStatus } from '../machine/run';
import type { StepStatus } from '../machine/step';
import { commit, failureJson, type Actor, type FailureFacts, type Intent } from '../store/guard';
import { unfinishedStep } from '../store/cancel';
import { releaseLease, type Fence } from '../store/leases';
import type { EngineLog } from '../scheduler/holder';
import type { AgentPort } from './port';

/** How much of what a step threw its failure keeps, so a long message cannot fill the run's record. */
const thrownLimit = 200;

/**
 * The failure of a step whose own code threw instead of returning a result: permanent, since the throw is a defect of that step, and kept to its run so the worker and its other runs go on.
 * @param step The step's name.
 * @param thrown What the step threw.
 * @param progress How far its call got, as far as the engine can tell.
 * @returns The failure, with its code and message.
 */
export function threwFailure(
  step: string,
  thrown: unknown,
  progress: Progress,
): CallFailure & Problem {
  const reason = describeThrown(thrown).slice(0, thrownLimit);
  return { ...problem(errors, 'error_step_threw', { step, reason }), retry: 'permanent', progress };
}

/** Everything a holder needs to run one step of its run; `leaseUntil` is when, by this process's clock, its lease runs out, `log` hears of what the engine cannot act on, and `agents` reaches the runtimes for agent steps. */
export interface Execution {
  readonly database: Database;
  readonly fence: Fence;
  readonly release: string;
  readonly signal: AbortSignal;
  readonly deadline: Date;
  readonly random: () => number;
  readonly leaseUntil: () => number;
  readonly log: EngineLog;
  readonly agents?: AgentPort;
  readonly runPage?: RunPage;
}

/** A step row as the executor reads it. */
export interface StepRow {
  readonly id: StepId;
  readonly status: StepStatus;
  readonly attempt: number;
  readonly callKey: CallKey | null;
  readonly input: JsonValue;
}

/** Where a step left itself and its run; a run that is no longer running means the holder stops. */
export interface StepOutcome {
  readonly step: StepStatus;
  readonly run: RunStatus;
}

/** The fields every commit of one execution shares. */
export interface CommitBase {
  readonly runId: Fence['runId'];
  readonly actor: Actor;
  readonly release: string;
}

/**
 * The run, holder actor and release every commit of an execution carries.
 * @param execution The execution.
 * @returns The shared commit fields.
 */
export function commitBase(execution: Execution): CommitBase {
  return {
    runId: execution.fence.runId,
    actor: { kind: 'holder', fence: execution.fence },
    release: execution.release,
  };
}

/**
 * Checks a step's output against its schema and JSON, so the stored row can be read back.
 * @param schema The step's output schema.
 * @param step The step name, for the problem.
 * @param value What the step returned.
 * @returns The JSON output, or error_step_output_invalid.
 */
export function outputJson(
  schema: z.ZodType,
  step: string,
  value: unknown,
): Result<JsonValue, Problem> {
  const checked = schema.safeParse(value);
  const parsed = checked.success ? z.json().safeParse(checked.data) : undefined;
  return parsed?.success === true
    ? ok(parsed.data)
    : err(problem(errors, 'error_step_output_invalid', { step }));
}

/**
 * Commits a move that leaves the run, and releases the lease in the same transaction.
 * @param open The transaction.
 * @param execution The execution.
 * @param intent The commit that moves the run off running.
 * @returns Nothing, or the refusal that rolls back.
 */
export async function leave(
  open: DatabaseTransaction,
  execution: Execution,
  intent: Intent<'running'>,
): Promise<Result<void, Problem>> {
  const moved = await commit(open, intent);
  if (!moved.ok) return moved;
  return releaseLease(open, execution.fence);
}

/**
 * Fails a step and its run, and releases the lease; a pending step is started first so the journal shows both moves.
 * @param open The transaction.
 * @param execution The execution.
 * @param step The step and the state it is in.
 * @param failure What went wrong.
 * @returns The failed outcome, or the refusal that rolls back.
 */
export async function failStep(
  open: DatabaseTransaction,
  execution: Execution,
  step: { readonly id: StepId; readonly from: 'pending' | 'running' | 'unknown' | 'waiting' },
  failure: FailureFacts,
): Promise<Result<StepOutcome, Problem>> {
  const base = commitBase(execution);
  const facts = await overdue(open, execution, failure);
  const json = failureJson(facts);
  if (step.from === 'pending') {
    const started = await commit(open, {
      ...base,
      run: { from: 'running' },
      step: { id: step.id, from: 'pending', to: 'running' },
      event: { type: 'step_started', data: {} },
    });
    if (!started.ok) return started;
  }
  const from = step.from === 'pending' ? 'running' : step.from;
  const stepFailed = await commit(open, {
    ...base,
    run: { from: 'running' },
    step: { id: step.id, from, to: 'failed', set: { failure: jsonb(json) } },
    event: { type: 'step_failed', data: json },
  });
  if (!stepFailed.ok) return stepFailed;
  const left = await leave(open, execution, {
    ...base,
    run: { from: 'running', to: 'failed', set: { failure: jsonb(json) } },
    event: { type: 'run_failed', data: json },
  });
  if (!left.ok) return left;
  const ending = await endingOf(open, step.id, facts);
  await tellEnded(open, execution.fence.runId, ending, execution.runPage);
  return ok({ step: 'failed', run: 'failed' });
}

/**
 * Reads a turn the watchdog stopped at its limit as the run's deadline when that deadline has passed, since a turn is stopped at the earlier of its stage's limit and the run's deadline.
 * @param open The transaction.
 * @param execution The execution.
 * @param failure What went wrong.
 * @returns error_run_deadline_passed for a stopped turn past the run's deadline, or the failure as it is.
 */
async function overdue(
  open: DatabaseTransaction,
  execution: Execution,
  failure: FailureFacts,
): Promise<FailureFacts> {
  if (failure.code !== 'error_runtime_timed_out') return failure;
  const run = await open
    .selectFrom('runs')
    .select('deadline_at')
    .where('id', '=', execution.fence.runId)
    .executeTakeFirstOrThrow();
  if (run.deadline_at.getTime() > Date.now()) return failure;
  return problem(errors, 'error_run_deadline_passed', { deadline: run.deadline_at.toISOString() });
}

/**
 * Picks how the card hears a failed run ended: out of time, out of budget, a step that reached its stage's limit, or failed.
 * @param open The transaction.
 * @param step The failed step.
 * @param failure What went wrong.
 * @returns The ending.
 */
async function endingOf(
  open: DatabaseTransaction,
  step: StepId,
  failure: FailureFacts,
): Promise<Ending> {
  if (failure.code === 'error_run_deadline_passed') return 'deadline';
  if (failure.code === 'error_run_budget_spent') return 'budget';
  if (failure.code !== 'error_runtime_timed_out') return 'failed';
  const row = await open
    .selectFrom('steps')
    .select('name')
    .where('id', '=', step)
    .executeTakeFirstOrThrow();
  return { stage: row.name };
}

/**
 * Ends a held run cancelled because its pending local step chose to, keeping the problem that says why on the run; the step's writes commit with it and the lease is released.
 * @param open The step's transaction.
 * @param execution The execution.
 * @param step The pending step that cancels.
 * @param reason Why the run ends.
 * @returns The cancelled outcome, or the refusal that rolls back.
 */
export async function cancelOn(
  open: DatabaseTransaction,
  execution: Execution,
  step: StepId,
  reason: FailureFacts,
): Promise<Result<StepOutcome, Problem>> {
  const json = failureJson(reason);
  const left = await leave(open, execution, {
    ...commitBase(execution),
    run: { from: 'running', to: 'cancelled', set: { failure: jsonb(json) } },
    step: { id: step, from: 'pending', to: 'cancelled' },
    event: { type: 'run_cancelled', data: json },
  });
  if (!left.ok) return left;
  await tellCancelled(open, execution.fence.runId);
  return ok({ step: 'cancelled', run: 'cancelled' });
}

/**
 * Cancels a held run after a member's cancel, with its unfinished step, tells its latest thread once, and releases the lease; `possibly_sent` stays, so the UI says an effect may have landed.
 * @param open The transaction.
 * @param execution The execution.
 * @returns The cancelled outcome, or the refusal that rolls back.
 */
export async function cancelHeld(
  open: DatabaseTransaction,
  execution: Execution,
): Promise<Result<StepOutcome, Problem>> {
  const step = await unfinishedStep(open, execution.fence.runId);
  const left = await leave(open, execution, {
    ...commitBase(execution),
    run: { from: 'running', to: 'cancelled', set: { waiting_on: null, wait_signal: null } },
    ...(step === undefined ? {} : { step: { ...step, to: 'cancelled' } }),
    event: { type: 'run_cancelled', data: step === undefined ? {} : { step: step.id } },
  });
  if (!left.ok) return left;
  await tellCancelled(open, execution.fence.runId);
  return ok({ step: 'cancelled', run: 'cancelled' });
}

/** The requeues a step already had, counted apart: outages, which its next outage backs off from, the rate limits it waited out, the seconds it waited out its current outage and when that outage was first requeued, and its tries in a row that paid for a model call and ended in an outage, this one included. */
export interface Requeues {
  readonly outages: number;
  readonly rateLimits: number;
  readonly outageWaited: number;
  readonly outageSince: Date | null;
  readonly outageTries: number;
}

/** A requeue for an outage: neither a rate-limit wait nor a wait for a resource another run holds. */
const outage = sql<boolean>`data->>'kind' IS DISTINCT FROM 'rate_limited' AND data->>'queued' IS NULL`;

/**
 * Counts the requeues a step already had, outages apart from rate-limit waits, so neither limits the other. It sums the waits of its current outage, those after the step's last progress, a model request of one of its sessions that completed, and after its last wait for a resource another run held, never the time a try ran, and finds when the first of them was; a step row ends at its success, so a remote step's outages all belong to one. It counts the step's tries in a row that paid for a model request and ended in an outage, this one included: those after its last other retry or rate-limit wait, so a try that paid nothing counts only in the waits. Waits for a resource another run holds count in neither. A lookup's requeues count apart from all of them.
 * @param database The database or the step's transaction.
 * @param runId The run.
 * @param stepId The step.
 * @returns The counts, the seconds waited, when the outage began, and the paid tries in a row.
 */
export async function requeuesOf(
  database: Database,
  runId: RunId,
  stepId: StepId,
): Promise<Requeues> {
  const answered = sql`SELECT 1 FROM usage JOIN sessions ON sessions.id = usage.session_id WHERE sessions.step_id = ${stepId} AND usage.complete`;
  const progress = sql<Date>`coalesce((SELECT max(usage.recorded_at) FROM usage JOIN sessions ON sessions.id = usage.session_id WHERE sessions.step_id = ${stepId} AND usage.complete), '-infinity')`;
  const ends = sql`SELECT ended.n, ended.at, ended.type, ended.data, lag(ended.at, 1, '-infinity') OVER (ORDER BY ended.n) AS began FROM step_events ended WHERE ended.run_id = ${runId} AND ((ended.type = 'step_retry' AND ended.step_id = ${stepId}) OR (ended.type = 'run_requeued' AND ended.data->>'step' = ${stepId} AND ended.data->>'lookup' IS NULL))`;
  const broken = sql<number>`coalesce((SELECT max(other.n) FROM (${ends}) other WHERE other.type = 'step_retry' OR other.data->>'kind' = 'rate_limited'), -1)`;
  const queued = sql<number>`coalesce((SELECT max(held.n) FROM (${ends}) held WHERE held.data->>'queued' IS NOT NULL), -1)`;
  const current = sql<boolean>`${outage} AND at > ${progress} AND n > ${queued}`;
  const paid = sql<number>`(SELECT count(*) FROM (${ends}) try WHERE try.type = 'run_requeued' AND try.data->>'kind' IS DISTINCT FROM 'rate_limited' AND try.data->>'queued' IS NULL AND try.n > ${broken} AND EXISTS (${answered} AND usage.recorded_at > try.began AND usage.recorded_at <= try.at))`;
  const paying = sql<number>`(SELECT count(*) FROM (SELECT 1) here WHERE EXISTS (${answered} AND usage.recorded_at > coalesce((SELECT max(last.at) FROM (${ends}) last), '-infinity')))`;
  return database
    .selectFrom('step_events')
    .select([
      sql<number>`(count(*) FILTER (WHERE data->>'kind' IS DISTINCT FROM 'rate_limited'))::int`.as(
        'outages',
      ),
      sql<number>`(count(*) FILTER (WHERE data->>'kind' = 'rate_limited'))::int`.as('rateLimits'),
      sql<number>`coalesce(sum((data->>'afterSeconds')::float8) FILTER (WHERE ${current}), 0)`.as(
        'outageWaited',
      ),
      sql<Date | null>`min(at) FILTER (WHERE ${current})`.as('outageSince'),
      sql<number>`(${paid} + ${paying})::int`.as('outageTries'),
    ])
    .where('run_id', '=', runId)
    .where('type', '=', 'run_requeued')
    .where(sql<string>`data->>'step'`, '=', stepId)
    .where(sql<string | null>`data->>'lookup'`, 'is', null)
    .executeTakeFirstOrThrow();
}

/**
 * The journal data of a backoff: a requeue names its step, the outage's kind and its code, and whether it waits for a resource another run holds, so a run that waits says why.
 * @param row The step row.
 * @param decision The retry or requeue.
 * @returns The event data.
 */
function backoffData(row: StepRow, decision: Backoff): JsonValue {
  if (decision.do === 'retry') return { afterSeconds: decision.afterSeconds };
  const { failure } = decision;
  const code = 'code' in failure && typeof failure.code === 'string' ? { code: failure.code } : {};
  const queued = failure.queued === true ? { queued: true } : {};
  return {
    afterSeconds: decision.afterSeconds,
    step: row.id,
    kind: failure.kind,
    ...code,
    ...queued,
  };
}

/** A retry, or a requeue with the outage that caused it. */
type Backoff =
  | { readonly do: 'retry'; readonly afterSeconds: number }
  | { readonly do: 'requeue'; readonly afterSeconds: number; readonly failure: CallFailure };

/**
 * Sends the step and its run back to the queue after a backoff, unless a cancel was asked; a requeue gives back the attempt it did not spend, and a rate-limit wait moves the run deadline by the wait.
 * @param open The outcome transaction.
 * @param execution The execution.
 * @param row The step row, running.
 * @param decision The retry or requeue.
 * @returns The pending outcome, or a refusal.
 */
export async function backOff(
  open: DatabaseTransaction,
  execution: Execution,
  row: StepRow,
  decision: Backoff,
): Promise<Result<StepOutcome, Problem>> {
  const left = await leave(open, execution, {
    ...commitBase(execution),
    run: {
      from: 'running',
      to: 'pending',
      set: {
        ready_at: sql<Date>`now() + make_interval(secs => ${decision.afterSeconds})`,
        ...(decision.do === 'requeue' && movesDeadline(decision.failure)
          ? moved(decision.afterSeconds)
          : {}),
      },
    },
    step: {
      id: row.id,
      from: 'running',
      to: 'pending',
      set: decision.do === 'requeue' ? { attempt: row.attempt - 1 } : {},
    },
    event: {
      type: decision.do === 'retry' ? 'step_retry' : 'run_requeued',
      data: backoffData(row, decision),
    },
    unlessCancelled: true,
  });
  return left.ok ? ok({ step: 'pending', run: 'pending' }) : left;
}
