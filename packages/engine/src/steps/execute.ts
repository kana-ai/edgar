import {
  err,
  fromPromise,
  ok,
  problem,
  stepId,
  type CallFailure,
  type Problem,
  type Result,
  type StepId,
} from '@edgar/core';
import {
  jsonb,
  mapDatabaseFailure,
  transaction,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import { boardOfStep, showBoard } from '../delivery/board';
import { enqueueAsk } from '../delivery/notify';
import { errors } from '../error';
import { recover } from '../machine/recover';
import { moved } from '../scheduler/wake';
import { commit, type FailureFacts } from '../store/guard';
import { replaying } from '../store/replay';
import { consumeSignal, refuseSignal, tellAnswered, type ConsumedSignal } from '../store/signals';
import {
  deriveCallKey,
  isCancel,
  isJump,
  waitSignal,
  type LocalStep,
  type Step,
  type WaitStep,
} from './define';
import { runAgent } from './agent';
import { runRemote } from './remote';
import {
  cancelOn,
  commitBase,
  type CommitBase,
  failStep,
  threwFailure,
  leave,
  outputJson,
  type Execution,
  type StepOutcome,
  type StepRow,
} from './settle';

/** A local step's own failure, kept apart from refusals so it is recorded after the rollback. */
interface LocalFailure {
  readonly failure: FailureFacts;
}

/**
 * The UI kind stored with a step at creation.
 * @param definition The step definition.
 * @returns model, tool, commit or hidden.
 */
function displayOf(definition: Step<unknown, unknown>): 'model' | 'tool' | 'commit' | 'hidden' {
  switch (definition.kind) {
    case 'local':
      return definition.show === true ? 'tool' : 'hidden';
    case 'remote':
      return definition.display ?? 'tool';
    case 'agent':
      return 'model';
    case 'wait':
      return 'tool';
    default:
      definition satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Creates the row of a step about to run under the holder's fence, with its call key from trusted lineage for a remote step.
 * @param open The holder's transaction.
 * @param step The holder's commit fields, the definition, position, iteration and input.
 * @returns The step id, or error_step_input_invalid when the input does not match the step's schema.
 */
export async function insertStep(
  open: DatabaseTransaction,
  step: {
    readonly base: CommitBase;
    readonly definition: Step<unknown, unknown>;
    readonly seq: number;
    readonly iteration: number;
    readonly input: JsonValue;
  },
): Promise<Result<StepId, Problem>> {
  const { definition, seq, iteration } = step;
  const runId = step.base.runId;
  const input = definition.input.safeParse(step.input);
  if (!input.success)
    return err(problem(errors, 'error_step_input_invalid', { step: definition.name }));
  const fenced = await commit(open, {
    ...step.base,
    run: { from: 'running' },
    event: { type: 'step_started', data: { step: definition.name, seq, iteration } },
    unlessCancelled: true,
  });
  if (!fenced.ok) return fenced;
  const remote = definition.kind === 'remote' ? definition : undefined;
  const row = await open
    .insertInto('steps')
    .values({
      run_id: runId,
      name: definition.name,
      seq,
      iteration,
      stage: definition.stage,
      kind: definition.kind,
      display: displayOf(definition),
      max_attempts:
        definition.kind === 'remote' || definition.kind === 'agent' ? definition.retry.attempts : 1,
      delivery: remote?.delivery ?? null,
      call_key:
        remote === undefined
          ? null
          : deriveCallKey(runId, { name: definition.name, iteration }, remote.target(input.data)),
      input: jsonb(step.input),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const board = boardOfStep(definition);
  if (board !== undefined) await showBoard(open, runId, board);
  return ok(stepId.parse(row.id));
}

/**
 * Runs one step of a held run as recovery decides: run it, send again with the same key, look it up, resume an agent's session, keep waiting, or nothing.
 * @param execution The holder's execution.
 * @param definition The step definition.
 * @param row The step row.
 * @returns Where the step and run ended up, or a refusal that tells the holder to stop.
 */
export async function executeStep(
  execution: Execution,
  definition: Step<unknown, unknown>,
  row: StepRow,
): Promise<Result<StepOutcome, Problem>> {
  const recovery = recover({
    kind: definition.kind,
    status: row.status,
    delivery: definition.kind === 'remote' ? definition.delivery : null,
  });
  if (recovery === 'done') return ok({ step: row.status, run: 'running' });
  const late = await pastDeadline(execution, definition, row);
  if (late !== undefined) return late;
  switch (definition.kind) {
    case 'local':
      return runLocal(execution, definition, row);
    case 'remote':
      return runRemote(execution, definition, row, recovery);
    case 'wait':
      return runWait(execution, definition, row);
    case 'agent':
      return runAgent(execution, definition, row);
    default:
      definition satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Fails a local or remote step that has not started once its run is past its deadline, so a late run does no more outside work; a wait keeps its own limit, an agent step checks the deadline with the budget, and a call already in flight is still resolved first.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row.
 * @returns The failed outcome, or undefined when the step may run.
 */
async function pastDeadline(
  execution: Execution,
  definition: Step<unknown, unknown>,
  row: StepRow,
): Promise<Result<StepOutcome, Problem> | undefined> {
  if (definition.kind !== 'local' && definition.kind !== 'remote') return undefined;
  if (row.status !== 'pending' || Date.now() < execution.deadline.getTime()) return undefined;
  const failure = problem(errors, 'error_run_deadline_passed', {
    deadline: execution.deadline.toISOString(),
  });
  return transaction(execution.database, (open) =>
    failStep(open, execution, { id: row.id, from: 'pending' }, failure),
  );
}

/**
 * Runs a local step's own code, turning a throw into that step's failure; a database failure it threw is thrown on, since the outcome transaction rolls back and retries on it.
 * @param definition The local step.
 * @param context The run, the step and the outcome transaction.
 * @param input The parsed input.
 * @returns What the step returned, or its throw as error_step_threw.
 */
async function ranLocal(
  definition: LocalStep<unknown, unknown, string>,
  context: Parameters<LocalStep<unknown, unknown, string>['run']>[0],
  input: unknown,
): Promise<Awaited<ReturnType<LocalStep<unknown, unknown, string>['run']>>> {
  const ran = await fromPromise(
    () => definition.run(context, input),
    (thrown): unknown => thrown,
  );
  if (ran.ok) return ran.value;
  if (mapDatabaseFailure(ran.error, 'statement') !== undefined) throw ran.error;
  const failure: CallFailure = threwFailure(definition.name, ran.error, 'not_sent');
  return err(failure);
}

/**
 * Runs a local step inside its outcome commit, recording the step it jumps to when it returns a jump; a failure rolls its writes back and is recorded in a second transaction.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row, pending.
 * @returns Where the step and run ended up, or a refusal.
 */
async function runLocal(
  execution: Execution,
  definition: LocalStep<unknown, unknown, string>,
  row: StepRow,
): Promise<Result<StepOutcome, Problem>> {
  const input = definition.input.safeParse(row.input);
  const done = await transaction(
    execution.database,
    async (open): Promise<Result<StepOutcome, Problem | LocalFailure>> => {
      if (!input.success)
        return err({
          failure: problem(errors, 'error_step_input_invalid', { step: definition.name }),
        });
      const result = await ranLocal(
        definition,
        { runId: execution.fence.runId, step: definition.name, transaction: open },
        input.data,
      );
      if (!result.ok) return err({ failure: result.error });
      if (isCancel(result.value)) return cancelOn(open, execution, row.id, result.value.reason);
      const jump = isJump(result.value) ? result.value : undefined;
      const value = jump === undefined ? result.value : jump.output;
      const output = outputJson(definition.output, definition.name, value);
      if (!output.ok) return err({ failure: output.error });
      const committed = await commit(open, {
        ...commitBase(execution),
        run: { from: 'running' },
        step: {
          id: row.id,
          from: 'pending',
          to: 'succeeded',
          set: {
            output: jsonb(output.value),
            jump_to: jump?.goto ?? null,
            started_at: sql<Date>`now()`,
          },
        },
        event: { type: 'step_succeeded', data: jump === undefined ? {} : { goto: jump.goto } },
        unlessCancelled: true,
      });
      return committed.ok ? ok<StepOutcome>({ step: 'succeeded', run: 'running' }) : committed;
    },
  );
  if (done.ok) return done;
  const error = done.error;
  if (!('failure' in error)) return err(error);
  const failure = error.failure;
  return transaction(execution.database, (open) =>
    failStep(open, execution, { id: row.id, from: 'pending' }, failure),
  );
}

/**
 * Takes the earliest kept signal of a name the wait step can read; each one its output schema refuses is marked refused, so a bad answer never fails the run.
 * @param open The holder's transaction, which holds the run's lock.
 * @param execution The execution.
 * @param wait The step row, the signal name and the wait's output schema.
 * @returns The readable signal, or undefined when none is kept.
 */
async function readableSignal(
  open: DatabaseTransaction,
  execution: Execution,
  wait: {
    readonly row: StepRow;
    readonly name: string;
    readonly output: WaitStep<unknown, unknown>['output'];
  },
): Promise<ConsumedSignal | undefined> {
  const { row, name, output } = wait;
  for (;;) {
    const signal = await consumeSignal(open, {
      runId: execution.fence.runId,
      name,
      stepId: row.id,
    });
    if (signal === undefined || output.safeParse(signal.payload).success) return signal;
    await refuseSignal(open, signal.signalId);
  }
}

/**
 * Locks the run, as a sender does, then finishes the wait step with the earliest kept signal of its name it can read, and tells the question's thread who answered.
 * @param open The holder's transaction.
 * @param execution The execution.
 * @param definition The wait step.
 * @param wait The step row, pending or waiting, and the signal name it waits for.
 * @returns The succeeded outcome or a refusal, or undefined when no readable signal is kept.
 */
async function consumeKept(
  open: DatabaseTransaction,
  execution: Execution,
  definition: WaitStep<unknown, unknown>,
  wait: { readonly row: StepRow; readonly name: string },
): Promise<Result<StepOutcome, Problem> | undefined> {
  const { row, name } = wait;
  await open
    .selectFrom('runs')
    .select('id')
    .where('id', '=', execution.fence.runId)
    .forUpdate()
    .execute();
  const signal = await readableSignal(open, execution, { row, name, output: definition.output });
  if (signal === undefined) return undefined;
  const consumed = await commit(open, {
    ...commitBase(execution),
    run: { from: 'running' },
    step: { id: row.id, from: row.status, to: 'succeeded', set: { output: jsonb(signal.payload) } },
    event: { type: 'signal_consumed', data: { signal: signal.signalId } },
  });
  if (!consumed.ok) return consumed;
  await tellAnswered(open, execution.fence.runId, signal);
  return ok<StepOutcome>({ step: 'succeeded', run: 'running' });
}

/**
 * Ends a replay that reaches a person wait with no answer kept, cancelled as asked: a replay asks nobody, and the question it recorded stays on the run.
 * @param open The wait's transaction.
 * @param execution The execution.
 * @param definition The wait step.
 * @param row The step row.
 * @returns The cancelled outcome, or undefined when the run waits as usual.
 */
async function askedReplay(
  open: DatabaseTransaction,
  execution: Execution,
  definition: WaitStep<unknown, unknown>,
  row: StepRow,
): Promise<Result<StepOutcome, Problem> | undefined> {
  if (definition.on !== 'person' || row.status !== 'pending') return undefined;
  if (!(await replaying(open, execution.fence.runId))) return undefined;
  const asked = problem(errors, 'error_replay_asked', { step: definition.name });
  return cancelOn(open, execution, row.id, asked);
}

/**
 * When a wait's own limit ends it: its limit from now, or, for a wait with `endsBy`, the end its input keeps when that comes first; none for a wait with no limit. The input is read only for a wait with `endsBy`.
 * @param definition The step definition.
 * @param row The step row, whose input may keep an end.
 * @returns The end, or null.
 */
function endOf(definition: WaitStep<unknown, unknown>, row: StepRow): RawBuilder<Date> | null {
  if (definition.timeoutSeconds === null) return null;
  const limit = sql<Date>`now() + make_interval(secs => ${definition.timeoutSeconds})`;
  if (definition.endsBy === undefined) return limit;
  const input = definition.input.safeParse(row.input);
  const by = input.success ? definition.endsBy(input.data) : undefined;
  return by === undefined ? limit : sql<Date>`least(${limit}, ${by.toISOString()}::timestamptz)`;
}

/**
 * Starts a wait or resumes one, with the run locked first. A kept signal of the wait's name that its output schema reads finishes it on either entry, and one it cannot read is refused. Otherwise a replay at a person wait ends as asked, and any other run waits until its limit, as `endOf` reads it. A time wait waits its own limit with the run's deadline clock stopped: the deadline moves by the wait on entry, and by any lateness on wake. A signal or person wait ends no later than the run's deadline, unless it outlives the deadline, when the deadline moves out to the wait's end instead; a person wait with no limit has none. Every person wait also queues its question's ask.
 * @param execution The execution.
 * @param definition The step definition.
 * @param row The step row, pending or waiting.
 * @returns Where the step and run ended up, or a refusal.
 */
async function runWait(
  execution: Execution,
  definition: WaitStep<unknown, unknown>,
  row: StepRow,
): Promise<Result<StepOutcome, Problem>> {
  const name = waitSignal(definition);
  return transaction(execution.database, async (open): Promise<Result<StepOutcome, Problem>> => {
    const consumed =
      name === null ? undefined : await consumeKept(open, execution, definition, { row, name });
    if (consumed !== undefined) return consumed;
    const asked = await askedReplay(open, execution, definition, row);
    if (asked !== undefined) return asked;
    const ends = endOf(definition, row);
    const timed = definition.on === 'time' && definition.timeoutSeconds !== null;
    const outlives = !timed && definition.outlivesDeadline === true && ends !== null;
    const limit =
      ends === null || outlives || timed ? ends : sql<Date>`least(${ends}, deadline_at)`;
    const stopped = timed && row.status === 'pending' ? moved(definition.timeoutSeconds) : {};
    const wakeAt = row.status === 'waiting' ? sql<Date>`coalesce(wake_at, ${limit})` : limit;
    const left = await leave(open, execution, {
      ...commitBase(execution),
      run: {
        from: 'running',
        to: 'waiting',
        set: {
          waiting_on: definition.on,
          wait_signal: name,
          wake_at: wakeAt,
          ...(outlives ? { deadline_at: sql<Date>`greatest(deadline_at, ${wakeAt})` } : {}),
          ...stopped,
        },
      },
      ...(row.status === 'pending' ? { step: { id: row.id, from: 'pending', to: 'waiting' } } : {}),
      event: { type: 'run_waiting', data: { on: definition.on } },
      unlessCancelled: true,
    });
    if (!left.ok) return left;
    if (definition.on === 'person')
      await enqueueAsk(open, execution.fence.runId, { id: row.id, name: definition.name });
    return ok<StepOutcome>({ step: 'waiting', run: 'waiting' });
  });
}
