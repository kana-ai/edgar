import {
  callKey,
  describeThrown,
  fromPromise,
  ok,
  stepId,
  type Problem,
  type Result,
} from '@edgar/core';
import {
  jsonb,
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type JsonValue,
} from '@edgar/database';
import { sql } from 'kysely';
import { tellEnded } from '../delivery/endings';
import { tellRequesterEnded } from '../delivery/requester';
import type { RunPage } from '../delivery/notify';
import { cancelReason, isCancelled, shutdownReason } from '../machine/decide';
import type { AgentPort } from '../steps/port';
import type { Step, Workflow } from '../steps/define';
import { executeStep, insertStep } from '../steps/execute';
import {
  cancelHeld,
  commitBase,
  leave,
  type Execution,
  type StepOutcome,
  type StepRow,
} from '../steps/settle';
import { commit, failureJson } from '../store/guard';
import { leaseSeconds, renewLease, type Fence } from '../store/leases';
import { pause } from './wake';

/** How the engine reports what it cannot act on; fields carry codes and ids, never secret values. */
export type EngineLog = (
  level: 'info' | 'warn',
  message: string,
  fields: Readonly<Record<string, unknown>>,
) => void;

/** What every holder of this process shares. */
export interface HolderContext {
  readonly database: Database;
  readonly release: string;
  readonly workflows: ReadonlyMap<string, Workflow>;
  readonly shutdown: AbortSignal;
  readonly random: () => number;
  readonly log: EngineLog;
  readonly agents?: AgentPort;
  readonly runPage?: RunPage;
}

/** The step a run should run next, with its row when one exists, the iteration it runs in and the input it gets. */
interface NextStep {
  readonly definition: Step<unknown, unknown>;
  readonly seq: number;
  readonly iteration: number;
  readonly row: StepRow | undefined;
  readonly input: JsonValue;
}

interface StoredStep extends StepRow {
  readonly name: string;
  readonly seq: number;
  readonly iteration: number;
  readonly output: JsonValue | null;
  readonly jumpTo: string | null;
}

/** A held run as one turn reads it. */
interface HeldRun {
  readonly workflow: string;
  readonly input: JsonValue;
  readonly fromStage: number;
  readonly steps: readonly StoredStep[];
}

/** How long a holder that hit a bug waits for its crash mark before the bug ends the process. */
const markMilliseconds = 5_000;

/**
 * Marks the held run crashed in its journal, with the worker that held it, so the reaper charges the crash to this run alone; best effort, since the process is about to exit, and a mark that fails leaves every run of the worker charged.
 * @param context The shared holder context.
 * @param fence The holder's fence.
 * @returns Once marked, or once the mark failed and was logged.
 */
async function markCrashed(context: HolderContext, fence: Fence): Promise<void> {
  const marked = await transaction(
    context.database,
    (open) =>
      commit(open, {
        runId: fence.runId,
        actor: { kind: 'holder', fence },
        release: context.release,
        run: { from: 'running' },
        event: { type: 'run_crashed', data: { worker: fence.workerId } },
      }),
    { signal: AbortSignal.timeout(markMilliseconds) },
  );
  if (!marked.ok)
    context.log('warn', 'crash not marked', { run: fence.runId, code: marked.error.code });
}

/** How long a holder waits before it tries again after the database failed it. */
const retryMilliseconds = 1_000;

/**
 * The position of a step in its workflow.
 * @param workflow The run's workflow.
 * @param name A step name the run's rows or a checked jump hold.
 * @returns The index, or a throw when the pinned workflow has no such step.
 */
function indexOf(workflow: Workflow, name: string): number {
  const index = workflow.steps.findIndex((definition) => definition.name === name);
  if (index < 0) throw new Error(`the workflow ${workflow.name} has no step ${name}`);
  return index;
}

/**
 * Picks what follows the latest row: the row itself until it succeeds, then the step it jumped to or the one after it. A jump back to it or an earlier step starts the next iteration there; a jump forward leaves the steps between without a row. Each step gets the latest row's output as input, the first the run's input. A cancelled row with a jump is a person's return: its target runs again with the input it had last.
 * @param workflow The run's workflow.
 * @param rows The run's step rows, by seq.
 * @param input The run's input.
 * @param fromStage The zero-based stage a retry starts from; its first step runs first, with the run's input.
 * @returns The next step, or undefined when the last step succeeded without a jump.
 */
export function nextStep(
  workflow: Workflow,
  rows: readonly StoredStep[],
  input: JsonValue,
  fromStage = 0,
): NextStep | undefined {
  const latest = rows.at(-1);
  const first = workflow.steps.find((definition) => definition.stage >= fromStage);
  if (latest === undefined)
    return first === undefined
      ? undefined
      : { definition: first, seq: 0, iteration: 0, row: undefined, input };
  const at = indexOf(workflow, latest.name);
  const returned = latest.status === 'cancelled' && latest.jumpTo !== null;
  if (latest.status !== 'succeeded' && !returned) {
    const definition = workflow.steps[at];
    if (definition === undefined) return undefined;
    const { seq, iteration } = latest;
    return { definition, seq, iteration, row: latest, input: latest.input };
  }
  const target = latest.jumpTo === null ? at + 1 : indexOf(workflow, latest.jumpTo);
  const definition = workflow.steps[target];
  if (definition === undefined) return undefined;
  const iteration = latest.iteration + (target <= at ? 1 : 0);
  const handed = returned
    ? (rows.findLast((row) => row.name === definition.name)?.input ?? null)
    : latest.output;
  return { definition, seq: latest.seq + 1, iteration, row: undefined, input: handed };
}

/**
 * Reads a held run's workflow, input and step rows.
 * @param database The typed database.
 * @param fence The holder's fence.
 * @returns The run, or the database failure.
 */
async function readRun(
  database: Database,
  fence: Fence,
): Promise<Result<HeldRun, DatabaseFailure>> {
  return read(database, async (reader) => {
    const run = await reader
      .selectFrom('runs')
      .select(['workflow', 'input', 'retry_from_stage'])
      .where('id', '=', fence.runId)
      .executeTakeFirstOrThrow();
    const rows = await reader
      .selectFrom('steps')
      .select([
        'id',
        'name',
        'seq',
        'iteration',
        'status',
        'attempt',
        'call_key',
        'input',
        'output',
        'jump_to',
      ])
      .where('run_id', '=', fence.runId)
      .orderBy('seq')
      .execute();
    const steps = rows.map((row) => ({
      id: stepId.parse(row.id),
      name: row.name,
      seq: row.seq,
      iteration: row.iteration,
      status: row.status,
      attempt: row.attempt,
      callKey: row.call_key === null ? null : callKey.parse(row.call_key),
      input: row.input,
      output: row.output,
      jumpTo: row.jump_to,
    }));
    const fromStage = run.retry_from_stage ?? 0;
    return { workflow: run.workflow, input: run.input, fromStage, steps };
  });
}

/** When, by this process's clock, the lease runs out; one writer, the holder's renewal loop. */
interface LeaseClock {
  until: number;
}

/**
 * Renews the lease until the holder stops, trying again soon after a failed renewal; a cancel request aborts the run's work with the cancel reason, a lost or run-out lease with its own.
 * @param context The shared holder context.
 * @param fence The holder's fence.
 * @param cancel Aborted on a cancel request or a lost lease.
 * @param clock The lease's end, moved forward on each renewal.
 * @param stopped Aborted when the holder is done.
 * @returns Once the holder stopped or the lease is gone.
 */
async function keepLease(
  context: HolderContext,
  fence: Fence,
  cancel: AbortController,
  clock: LeaseClock,
  stopped: AbortSignal,
): Promise<void> {
  const state = { failed: false };
  while (!stopped.aborted) {
    await pause(state.failed ? retryMilliseconds : (leaseSeconds * 1000) / 3, stopped);
    if (stopped.aborted) return;
    const asked = Date.now();
    const renewed = await transaction(context.database, (open) => renewLease(open, fence));
    if (renewed.ok) clock.until = asked + leaseSeconds * 1000;
    if (renewed.ok && renewed.value.cancelRequested) cancel.abort(cancelReason);
    if (!renewed.ok && (renewed.error.code === 'error_lease_lost' || Date.now() >= clock.until)) {
      cancel.abort('lease_lost');
      return;
    }
    state.failed = !renewed.ok;
  }
}

/**
 * Leaves the run in a state with no holder: failed, succeeded or back in the queue; a requeue is refused once a cancel was asked, and a failed run tells its card and thread.
 * @param execution The execution.
 * @param to Where the run goes.
 * @param failure Why it failed, for a failed run.
 * @returns Nothing, or the refusal when the run moved.
 */
async function release(
  execution: Execution,
  to: 'succeeded' | 'pending' | 'failed',
  failure?: Problem,
): Promise<Result<void, Problem>> {
  const json = failure === undefined ? {} : failureJson(failure);
  const type = {
    succeeded: 'run_succeeded',
    pending: 'run_requeued',
    failed: 'run_failed',
  } as const;
  return transaction(execution.database, async (open) => {
    const left = await leave(open, execution, {
      ...commitBase(execution),
      run: {
        from: 'running',
        to,
        set:
          to === 'failed'
            ? { failure: jsonb(json) }
            : to === 'pending'
              ? { ready_at: sql<Date>`now()` }
              : {},
      },
      event: { type: type[to], data: json },
      ...(to === 'pending' ? { unlessCancelled: true } : {}),
    });
    if (left.ok && to === 'failed')
      await tellEnded(open, execution.fence.runId, 'failed', execution.runPage);
    if (left.ok && to === 'succeeded')
      await tellRequesterEnded(open, execution.fence.runId, 'succeeded');
    return left;
  });
}

/**
 * Runs the next step of a held run; a step with no row yet gets one under the fence, and the walk reads it back on its next turn.
 * @param execution The execution.
 * @param next The step to run.
 * @returns Where the step and run ended up, or a refusal.
 */
async function runNext(
  execution: Execution,
  next: NextStep,
): Promise<Result<StepOutcome, Problem>> {
  if (next.row !== undefined) return executeStep(execution, next.definition, next.row);
  const inserted = await transaction(execution.database, async (open) =>
    insertStep(open, {
      base: commitBase(execution),
      definition: next.definition,
      seq: next.seq,
      iteration: next.iteration,
      input: next.input,
    }),
  );
  if (inserted.ok) return ok({ step: 'pending', run: 'running' });
  if (inserted.error.code !== 'error_step_input_invalid') return inserted;
  const failed = await release(execution, 'failed', inserted.error);
  return failed.ok ? ok({ step: 'failed', run: 'failed' }) : failed;
}

/**
 * Takes one turn of the walk: cancel when asked, finish when every step succeeded, otherwise run the next step.
 * @param context The shared holder context.
 * @param execution The execution.
 * @returns Where the step and run ended up, or a refusal.
 */
async function turn(
  context: HolderContext,
  execution: Execution,
): Promise<Result<StepOutcome, Problem>> {
  if (isCancelled(execution.signal))
    return transaction(execution.database, (open) => cancelHeld(open, execution));
  const run = await readRun(execution.database, execution.fence);
  if (!run.ok) return run;
  const workflow = context.workflows.get(run.value.workflow);
  if (workflow === undefined)
    throw new Error(`claimed a run of ${run.value.workflow}, which this release does not load`);
  const next = nextStep(workflow, run.value.steps, run.value.input, run.value.fromStage);
  if (next !== undefined) return runNext(execution, next);
  const done = await release(execution, 'succeeded');
  return done.ok ? ok({ step: 'succeeded', run: 'succeeded' }) : done;
}

/**
 * Cancels the held run and its unfinished step.
 * @param execution The execution.
 * @returns A short reason for the log.
 */
async function cancelNow(execution: Execution): Promise<string> {
  const cancelled = await transaction(execution.database, (open) => cancelHeld(open, execution));
  return cancelled.ok ? 'cancelled' : cancelled.error.code;
}

/**
 * Hands the run back to the queue for a stopping process, or cancels it when a cancel was asked.
 * @param execution The execution.
 * @returns A short reason for the log.
 */
async function stopForShutdown(execution: Execution): Promise<string> {
  const requeued = await release(execution, 'pending');
  if (requeued.ok) return 'requeued for shutdown';
  return requeued.error.code === 'error_run_cancel_requested'
    ? cancelNow(execution)
    : requeued.error.code;
}

/**
 * Whether a failed turn is worth another try: the database failed it, it has not failed for about a lease in a row, and the lease has time left.
 * @param error Why the turn failed.
 * @param failures How many turns in a row the database failed.
 * @param execution The execution.
 * @returns True when the holder should pause and take the turn again.
 */
function tryAgain(error: Problem, failures: number, execution: Execution): boolean {
  return (
    'retry' in error &&
    failures < leaseSeconds &&
    execution.leaseUntil() - Date.now() > retryMilliseconds
  );
}

/**
 * Walks a held run's steps until it leaves running: waiting, back in the queue, finished, cancelled, or taken by another holder; a turn the database failed is taken again after a pause, and a turn a shutdown stopped hands the run back to the queue.
 * @param context The shared holder context.
 * @param execution The execution.
 * @returns A short reason the walk stopped, for the log.
 */
async function walk(context: HolderContext, execution: Execution): Promise<string> {
  const state = { failures: 0 };
  for (;;) {
    if (context.shutdown.aborted) return stopForShutdown(execution);
    const outcome = await turn(context, execution);
    if (!outcome.ok && tryAgain(outcome.error, state.failures, execution)) {
      state.failures += 1;
      context.log('warn', 'turn failed', { run: execution.fence.runId, code: outcome.error.code });
      await pause(retryMilliseconds, context.shutdown);
      continue;
    }
    state.failures = 0;
    if (!outcome.ok && context.shutdown.aborted) return stopForShutdown(execution);
    if (!outcome.ok && outcome.error.code === 'error_run_cancel_requested')
      return cancelNow(execution);
    if (!outcome.ok) return outcome.error.code;
    if (outcome.value.run !== 'running') return outcome.value.run;
    if (outcome.value.step !== 'succeeded' && outcome.value.step !== 'pending')
      return outcome.value.step;
  }
}

/**
 * Aborts a held run's work with the shutdown reason once the process stops, at once when it already has.
 * @param shutdown The process's stop signal.
 * @param cancel The run's controller.
 * @param stopped Aborted once the holder let go, which stops the listening.
 * @returns Nothing.
 */
function linkShutdown(shutdown: AbortSignal, cancel: AbortController, stopped: AbortSignal): void {
  const abort = (): void => {
    cancel.abort(shutdownReason);
  };
  if (shutdown.aborted) abort();
  shutdown.addEventListener('abort', abort, { once: true });
  stopped.addEventListener(
    'abort',
    () => {
      shutdown.removeEventListener('abort', abort);
    },
    { once: true },
  );
}

/**
 * Moves a claimed run to running and reads its deadline and whether a cancel was asked.
 * @param context The holder's context.
 * @param fence The holder's fence.
 * @returns The run's deadline and cancel time, or the refusal when the run moved.
 */
async function startHeld(context: HolderContext, fence: Fence) {
  return transaction(context.database, async (open) => {
    const moved = await commit(open, {
      runId: fence.runId,
      actor: { kind: 'holder', fence },
      release: context.release,
      run: {
        from: 'claimed',
        to: 'running',
        set: { started_at: sql<Date>`coalesce(started_at, now())` },
      },
      event: { type: 'run_started', data: {} },
    });
    if (!moved.ok) return moved;
    return ok(
      await open
        .selectFrom('runs')
        .select(['deadline_at', 'cancel_requested_at'])
        .where('id', '=', fence.runId)
        .executeTakeFirstOrThrow(),
    );
  });
}

/**
 * Holds one claimed run: starts it, renews its lease, and walks its steps until it leaves running; a shutdown aborts the running step with the shutdown reason, which records nothing, and the run goes back to the queue. A bug that throws marks the run crashed first, then ends the holder with the bug, which ends the process.
 * @param context The shared holder context.
 * @param fence The fence the claim returned.
 * @returns Once the holder let go of the run.
 */
export async function holdRun(context: HolderContext, fence: Fence): Promise<void> {
  const clock: LeaseClock = { until: Date.now() + leaseSeconds * 1000 };
  const started = await startHeld(context, fence);
  if (!started.ok) {
    context.log('warn', 'run not started', { run: fence.runId, code: started.error.code });
    return;
  }
  const run = started.value;
  const cancel = new AbortController();
  if (run.cancel_requested_at !== null) cancel.abort(cancelReason);
  const stopped = new AbortController();
  linkShutdown(context.shutdown, cancel, stopped.signal);
  const leasing = keepLease(context, fence, cancel, clock, stopped.signal);
  const execution: Execution = {
    database: context.database,
    fence,
    release: context.release,
    signal: cancel.signal,
    deadline: run.deadline_at,
    random: context.random,
    leaseUntil: () => clock.until,
    log: context.log,
    ...(context.agents === undefined ? {} : { agents: context.agents }),
    ...(context.runPage === undefined ? {} : { runPage: context.runPage }),
  };
  const walked = await fromPromise(
    async () => walk(context, execution),
    (thrown) => thrown,
  ).finally(() => {
    stopped.abort();
  });
  if (!walked.ok) {
    await markCrashed(context, fence);
    throw new Error(`the holder of run ${fence.runId} hit a bug: ${describeThrown(walked.error)}`, {
      cause: walked.error,
    });
  }
  await leasing;
  context.log('info', 'run released', { run: fence.runId, reason: walked.value });
}
