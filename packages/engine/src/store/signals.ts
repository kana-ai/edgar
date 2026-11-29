import {
  epoch,
  err,
  ok,
  problem,
  type Problem,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { errors } from '../error';
import { followThread } from '../delivery/notify';
import { notifyWake } from '../scheduler/wake';
import { append, commit, type JournalActor } from './guard';

/** The signal a run waits on until a person merges or closes its pull request, or the pull request conflicts with its base. */
export const pullSignal = 'pull.closed';

/** The signal kept on a run that opened a pull request when its card closes upstream; no wait takes it, so the run goes on, and the pull watch reads it while the pull request stays open. */
export const cardClosedSignal = 'card.closed';

/** A signal for a run; repeats with the same name and dedupe key are kept once. */
export interface SignalInput {
  readonly runId: RunId;
  readonly name: string;
  readonly dedupeKey: string;
  readonly payload: JsonValue;
  readonly sender: JournalActor;
  readonly release: string;
  /** The email of the person who answered, when a person's answer is the signal; the question's thread hears who it was, if they are a member. */
  readonly answeredBy?: string;
}

/** The receipt of a signal; a repeat returns the first signal's id. */
export interface SignalReceipt {
  readonly signalId: string;
  readonly repeated: boolean;
}

/** A run's deadline window in seconds: the one a person's answer granted before, or its first one, rounded since the deadline comes from edgard's clock and the creation time from the database's. */
const deadlineWindow = sql<number>`coalesce(deadline_seconds, greatest(1, round(extract(epoch from deadline_at - created_at)))::integer)`;

/** What a person's answer sets on the run it wakes: a full deadline window from now, kept for the next answer. */
export const rearmed = {
  deadline_seconds: deadlineWindow,
  deadline_at: sql<Date>`now() + make_interval(secs => ${deadlineWindow})`,
};

/**
 * Keeps a signal for a run once, a refused one aside, and wakes the run when it waits on a signal of this name; waking it from a person wait grants its deadline window again, and tells the question's thread which member answered.
 * @param transaction The sender's transaction.
 * @param input The signal.
 * @returns The receipt, or error_run_not_found.
 */
export async function sendSignal(
  transaction: DatabaseTransaction,
  input: SignalInput,
): Promise<Result<SignalReceipt, Problem>> {
  const run = await transaction
    .selectFrom('runs')
    .select(['status', 'epoch', 'waiting_on', 'wait_signal'])
    .where('id', '=', input.runId)
    .forUpdate()
    .executeTakeFirst();
  if (run === undefined) return err(problem(errors, 'error_run_not_found', { run: input.runId }));
  const inserted = await transaction
    .insertInto('signals')
    .values({
      run_id: input.runId,
      name: input.name,
      dedupe_key: input.dedupeKey,
      payload: jsonb(input.payload),
      sent_by: input.sender.id,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['run_id', 'name', 'dedupe_key'])
        .where('status', '<>', 'refused')
        .doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  if (inserted === undefined)
    return ok({ signalId: await firstSignal(transaction, input), repeated: true });
  const kept = await append(transaction, {
    runId: input.runId,
    actor: input.sender,
    release: input.release,
    event: { type: 'signal_kept', data: { signal: inserted.id, name: input.name } },
  });
  if (!kept.ok) return kept;
  if (run.status === 'waiting' && run.wait_signal === input.name) {
    const woken = await wake(transaction, input, run, inserted.id);
    if (!woken.ok) return woken;
  }
  return ok({ signalId: inserted.id, repeated: false });
}

/**
 * Moves a run that waits on the signal back to the queue under its fence, granting its deadline window again when a person answered.
 * @param transaction The sender's transaction, which holds the run's lock.
 * @param input The signal.
 * @param run The run's epoch and what it waits on, as read under the lock.
 * @param signalId The kept signal.
 * @returns Nothing, or the refusal.
 */
async function wake(
  transaction: DatabaseTransaction,
  input: SignalInput,
  run: { readonly epoch: number; readonly waiting_on: string | null },
  signalId: string,
): Promise<Result<void, Problem>> {
  const woken = await commit(transaction, {
    runId: input.runId,
    actor: { kind: 'engine', id: 'signals', epoch: epoch.parse(run.epoch) },
    release: input.release,
    run: {
      from: 'waiting',
      to: 'pending',
      set: {
        waiting_on: null,
        wait_signal: null,
        ready_at: sql<Date>`now()`,
        ...(run.waiting_on === 'person' ? rearmed : {}),
      },
    },
    event: { type: 'run_woken', data: { signal: signalId } },
  });
  if (!woken.ok) return woken;
  await notifyWake(transaction);
  if (run.waiting_on === 'person' && input.answeredBy !== undefined)
    await tellAnswered(transaction, input.runId, input.dedupeKey, input.answeredBy);
  return ok(undefined);
}

/**
 * Queues "Answered by" to the run's latest thread, once per answer, when the email belongs to an active member; nobody else is named.
 * @param transaction The sender's transaction.
 * @param run The run the answer woke.
 * @param answer The answer's dedupe key.
 * @param email Who answered.
 * @returns Once the update is queued or skipped.
 */
async function tellAnswered(
  transaction: DatabaseTransaction,
  run: RunId,
  answer: string,
  email: string,
): Promise<void> {
  const member = await transaction
    .selectFrom('members')
    .select(['display_name', 'email'])
    .where('email', '=', email)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (member === undefined) return;
  await followThread(transaction, run, `${run}:answered:${answer}`, {
    kind: 'answered',
    by: { name: member.display_name, email: member.email },
  });
}

/**
 * Reads the id of the signal an earlier send kept.
 * @param transaction The sender's transaction.
 * @param input The repeated signal.
 * @returns The first signal's id.
 */
async function firstSignal(transaction: DatabaseTransaction, input: SignalInput): Promise<string> {
  const row = await transaction
    .selectFrom('signals')
    .select('id')
    .where('run_id', '=', input.runId)
    .where('name', '=', input.name)
    .where('dedupe_key', '=', input.dedupeKey)
    .where('status', '<>', 'refused')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Marks a signal its wait step could not read as refused, so it frees its dedupe key and the wait goes on to the next kept signal.
 * @param transaction The holder's transaction, which consumed the signal.
 * @param signalId The signal.
 * @returns Nothing.
 */
export async function refuseSignal(
  transaction: DatabaseTransaction,
  signalId: string,
): Promise<void> {
  await transaction
    .updateTable('signals')
    .set({ status: 'refused', consumed_by: null })
    .where('id', '=', signalId)
    .execute();
}

/**
 * Consumes the earliest kept signal of a name for a wait step; the caller holds the run's fence and commits signal_consumed.
 * @param transaction The holder's transaction.
 * @param wait The run, the signal name and the consuming step.
 * @returns The signal's payload, or undefined when none is kept.
 */
export async function consumeSignal(
  transaction: DatabaseTransaction,
  wait: { readonly runId: RunId; readonly name: string; readonly stepId: StepId },
): Promise<{ readonly signalId: string; readonly payload: JsonValue } | undefined> {
  return transaction
    .updateTable('signals')
    .set({ status: 'consumed', consumed_by: wait.stepId })
    .where('id', '=', (builder) =>
      builder
        .selectFrom('signals')
        .select('id')
        .where('run_id', '=', wait.runId)
        .where('name', '=', wait.name)
        .where('status', '=', 'kept')
        .orderBy('created_at')
        .orderBy('id')
        .limit(1)
        .forUpdate(),
    )
    .returning(['id as signalId', 'payload'])
    .executeTakeFirst();
}
