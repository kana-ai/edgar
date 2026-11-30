import {
  epoch,
  err,
  ok,
  problem,
  type Epoch,
  type Problem,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue, type Tables } from '@edgar/database';
import { sql, type UpdateObject } from 'kysely';
import { boardOfEnd, boardOfWait, showBoard } from '../delivery/board';
import { errors } from '../error';
import { moveRun, type EventType, type RunMove, type RunStatus } from '../machine/run';
import { stepMoves, type StepStatus } from '../machine/step';
import { tokenHash, type Fence } from './leases';

/** Who writes: the lease holder, or the engine, a member or a feeder, who always bump the epoch. */
export type Actor =
  | { readonly kind: 'holder'; readonly fence: Fence }
  | { readonly kind: 'engine' | 'member' | 'feeder'; readonly id: string; readonly epoch: Epoch };

/** Who appended a journal line that changes no state. */
export interface JournalActor {
  readonly kind: 'engine' | 'worker' | 'member' | 'feeder' | 'agent';
  readonly id: string;
}

/** The run columns a commit may set beside the state. */
export type RunPatch = Omit<
  UpdateObject<Tables, 'runs'>,
  'id' | 'project_id' | 'status' | 'epoch' | 'event_count' | 'updated_at'
>;

/** The step columns a commit may set beside the state. */
type StepPatch = Omit<UpdateObject<Tables, 'steps'>, 'id' | 'run_id' | 'status'>;

/** One journal line. */
export interface JournalEvent {
  readonly type: EventType;
  readonly data: JsonValue;
}

/** One fenced state change: the run move the compiler checked, an optional step move, and its journal line; `unlessCancelled` refuses it once a cancel was asked. */
export interface Intent<From extends RunStatus> {
  readonly runId: RunId;
  readonly actor: Actor;
  readonly release: string;
  readonly run: RunMove<From> & { readonly set?: RunPatch };
  readonly step?: {
    readonly id: StepId;
    readonly from: StepStatus;
    readonly to: StepStatus;
    readonly set?: StepPatch;
  };
  readonly event: JournalEvent;
  readonly unlessCancelled?: true;
}

/** Why a commit wrote nothing: the run is missing, or its state, epoch or lease changed underneath. */
export type CommitRefusal = Problem;

/** The failure facts a run or step row records, as JSON. */
export interface FailureFacts {
  readonly code?: string;
  readonly kind: string;
  readonly message?: string;
  readonly retry?: string;
  readonly progress?: string;
}

/**
 * Turns failure facts into the JSON a `failure` column stores; never the cause, which can hold vendor text.
 * @param failure The problem or call failure.
 * @returns The stored JSON.
 */
export function failureJson(failure: FailureFacts): JsonValue {
  return {
    code: failure.code ?? null,
    kind: failure.kind,
    message: failure.message ?? null,
    retry: failure.retry ?? null,
    progress: failure.progress ?? null,
  };
}

/** Where a commit put its journal line. */
export interface Committed {
  readonly epoch: Epoch;
  readonly n: number;
}

const finished: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled']);

/**
 * Reads why a guarded update matched nothing.
 * @param transaction The commit's transaction.
 * @param intent The refused state change.
 * @returns error_run_not_found, error_run_cancel_requested for a move a cancel stops, or error_run_moved with the current state and epoch.
 */
async function refusal<From extends RunStatus>(
  transaction: DatabaseTransaction,
  intent: Intent<From>,
): Promise<CommitRefusal> {
  const runId = intent.runId;
  const row = await transaction
    .selectFrom('runs')
    .select(['status', 'epoch', 'cancel_requested_at'])
    .where('id', '=', runId)
    .executeTakeFirst();
  if (row === undefined) return problem(errors, 'error_run_not_found', { run: runId });
  if (
    intent.unlessCancelled === true &&
    row.cancel_requested_at !== null &&
    row.status === intent.run.from
  )
    return problem(errors, 'error_run_cancel_requested', { run: runId });
  return problem(errors, 'error_run_moved', { run: runId, status: row.status, epoch: row.epoch });
}

/**
 * Moves the run row under the fence and takes the next journal position; this takes the run's row lock.
 * @param transaction The commit's transaction.
 * @param intent The state change.
 * @returns The new epoch and position, or undefined when nothing matched.
 */
async function moveRunRow<From extends RunStatus>(
  transaction: DatabaseTransaction,
  intent: Intent<From>,
): Promise<{ readonly epoch: number; readonly event_count: number } | undefined> {
  const actor = intent.actor;
  const to: RunStatus = intent.run.to ?? intent.run.from;
  const query = transaction
    .updateTable('runs')
    .set((builder) => ({
      ...intent.run.set,
      status: to,
      event_count: builder('event_count', '+', 1),
      epoch: actor.kind === 'holder' ? builder.ref('epoch') : builder('epoch', '+', 1),
      updated_at: sql<Date>`now()`,
      ...(finished.has(to) && to !== intent.run.from ? { finished_at: sql<Date>`now()` } : {}),
    }))
    .where('id', '=', intent.runId)
    .where('status', '=', intent.run.from)
    .where('epoch', '=', actor.kind === 'holder' ? actor.fence.epoch : actor.epoch);
  const fenced =
    actor.kind === 'holder'
      ? query.where((builder) =>
          builder.exists(
            builder
              .selectFrom('leases')
              .select(sql<number>`1`.as('held'))
              .where('leases.kind', '=', 'run')
              .where('leases.subject_id', '=', intent.runId)
              .where('leases.epoch', '=', actor.fence.epoch)
              .where('leases.token_hash', '=', tokenHash(actor.fence.token)),
          ),
        )
      : query;
  const guarded =
    intent.unlessCancelled === true ? fenced.where('cancel_requested_at', 'is', null) : fenced;
  return guarded.returning(['epoch', 'event_count']).executeTakeFirst();
}

/**
 * Moves the step row from the state the intent expects.
 * @param transaction The commit's transaction.
 * @param runId The run the step belongs to.
 * @param step The step move.
 * @returns True when the step was in the expected state.
 */
async function moveStepRow(
  transaction: DatabaseTransaction,
  runId: RunId,
  step: NonNullable<Intent<RunStatus>['step']>,
): Promise<boolean> {
  const allowed: readonly StepStatus[] = stepMoves[step.from];
  if (!allowed.includes(step.to))
    throw new Error(`a step cannot move from ${step.from} to ${step.to}`);
  const updated = await transaction
    .updateTable('steps')
    .set({
      ...step.set,
      status: step.to,
      ...(finished.has(step.to) ? { finished_at: sql<Date>`now()` } : {}),
    })
    .where('id', '=', step.id)
    .where('run_id', '=', runId)
    .where('status', '=', step.from)
    .executeTakeFirst();
  return updated.numUpdatedRows === 1n;
}

/**
 * Writes one journal line at a position the caller already took on the run row.
 * @param transaction The commit's transaction.
 * @param line The run, position, epoch, step, writer and event.
 * @returns Once the line is inserted.
 */
export async function insertEvent(
  transaction: DatabaseTransaction,
  line: {
    readonly runId: RunId;
    readonly n: number;
    readonly epoch: number;
    readonly stepId: StepId | null;
    readonly actor: JournalActor;
    readonly release: string;
    readonly event: JournalEvent;
  },
): Promise<void> {
  await transaction
    .insertInto('step_events')
    .values({
      run_id: line.runId,
      n: line.n,
      step_id: line.stepId,
      epoch: line.epoch,
      type: line.event.type,
      actor_kind: line.actor.kind,
      actor_id: line.actor.id,
      release: line.release,
      data: jsonb(line.event.data),
    })
    .execute();
}

/**
 * Names the writer of a commit in the journal.
 * @param actor The commit's actor.
 * @returns The journal actor.
 */
function journalActor(actor: Actor): JournalActor {
  return actor.kind === 'holder'
    ? { kind: 'worker', id: actor.fence.workerId }
    : { kind: actor.kind, id: actor.id };
}

/**
 * Owes the labels that say on the run's card who it waits on, once the run starts waiting or ends.
 * @param transaction The commit's transaction.
 * @param intent The state change, already written.
 * @returns Once owed or skipped.
 */
async function showMove<From extends RunStatus>(
  transaction: DatabaseTransaction,
  intent: Intent<From>,
): Promise<void> {
  const to: RunStatus = intent.run.to ?? intent.run.from;
  if (to === intent.run.from) return;
  if (to === 'succeeded' || to === 'failed' || to === 'cancelled')
    await showBoard(transaction, intent.runId, boardOfEnd(to));
  const on = intent.run.set?.waiting_on;
  if (to === 'waiting' && (on === 'person' || on === 'signal' || on === 'time'))
    await showBoard(transaction, intent.runId, boardOfWait(on));
}

/**
 * The one guarded write: moves the run under its fence, moves the step, and appends the journal line, all in the caller's transaction.
 * @param transaction The caller's transaction; a refusal must roll it back.
 * @param intent The state change.
 * @returns The epoch and journal position, error_engine_move_refused for a move the run move table does not list, or why nothing was written.
 */
export async function commit<From extends RunStatus>(
  transaction: DatabaseTransaction,
  intent: Intent<From>,
): Promise<Result<Committed, CommitRefusal>> {
  const to = intent.run.to;
  if (to !== undefined && to !== intent.run.from) {
    const legal = moveRun(intent.run.from, to);
    if (!legal.ok) return legal;
  }
  const moved = await moveRunRow(transaction, intent);
  if (moved === undefined) return err(await refusal(transaction, intent));
  if (intent.step !== undefined && !(await moveStepRow(transaction, intent.runId, intent.step))) {
    return err(await refusal(transaction, intent));
  }
  await insertEvent(transaction, {
    runId: intent.runId,
    n: moved.event_count,
    epoch: moved.epoch,
    stepId: intent.step?.id ?? null,
    actor: journalActor(intent.actor),
    release: intent.release,
    event: intent.event,
  });
  await showMove(transaction, intent);
  return ok({ epoch: epoch.parse(moved.epoch), n: moved.event_count });
}

/**
 * Appends a journal line that changes no state and fences no holder, such as a kept signal or a cancel request.
 * @param transaction The caller's transaction.
 * @param line The run, writer, release and event.
 * @returns The epoch and journal position, or error_run_not_found.
 */
export async function append(
  transaction: DatabaseTransaction,
  line: {
    readonly runId: RunId;
    readonly actor: JournalActor;
    readonly release: string;
    readonly event: JournalEvent;
  },
): Promise<Result<Committed, CommitRefusal>> {
  const row = await transaction
    .updateTable('runs')
    .set((builder) => ({
      event_count: builder('event_count', '+', 1),
      updated_at: sql<Date>`now()`,
    }))
    .where('id', '=', line.runId)
    .returning(['epoch', 'event_count'])
    .executeTakeFirst();
  if (row === undefined) return err(problem(errors, 'error_run_not_found', { run: line.runId }));
  await insertEvent(transaction, { ...line, n: row.event_count, epoch: row.epoch, stepId: null });
  return ok({ epoch: epoch.parse(row.epoch), n: row.event_count });
}
