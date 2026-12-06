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
import { z } from 'zod';
import { errors } from '../error';
import { followThread } from '../delivery/notify';
import { notifyWake, rearmed } from '../scheduler/wake';
import { append, commit, type JournalActor } from './guard';

/** The signal that keeps a team member's comment for a run that was busy when it came, so the run's revision starts from it once the run rests in its merge wait; no step waits on it. */
export const heldSignal = 'comment.held';

/** The signal a review keeps on the run that opened a pull request when it is about to push fixes to that pull request's branch, so no revision, catch-up or other review writes to the branch until the review ends; no step waits on it. */
export const writerSignal = 'pull.writer';

/** The signal a run waits on until a person merges or closes its pull request, the pull request conflicts with its base, a person marks it ready for review before anybody was told of it, or a revision or a review hands over a push to it. */
export const pullSignal = 'pull.closed';

/** The signal kept on a run that opened a pull request when its card closes upstream; no wait takes it, so the run goes on, and the pull watch reads it while the pull request stays open. */
export const cardClosedSignal = 'card.closed';

/** The signal one part of a change across repositories keeps on the first attempt of the run that planned the change when it ends without a pull request, once per part's run; no wait takes it, so the run hears it at its next step boundary, and the pull watch reads it while the run rests on its pull request. */
export const partEndedSignal = 'part.ended';

/** A signal for a run; repeats with the same name and dedupe key are kept once. */
export interface SignalInput {
  readonly runId: RunId;
  readonly name: string;
  readonly dedupeKey: string;
  readonly payload: JsonValue;
  readonly sender: JournalActor;
  readonly release: string;
  /** The email of the person who answered, when a person's answer is the signal; once a wait takes it, the question's thread hears who it was, if they are a member. */
  readonly answeredBy?: string;
  /** What that person answered, in their words, which the thread quotes after their name. */
  readonly answer?: string;
}

/** The receipt of a signal; a repeat returns the first signal's id. */
export interface SignalReceipt {
  readonly signalId: string;
  readonly repeated: boolean;
}

/**
 * Keeps a signal for a run once, a refused one aside, and wakes the run when it waits on a signal of this name; waking it from a person wait grants its deadline window again. Nobody is told who answered until a wait takes the answer.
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
      answered: answeredOf(input),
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
  return ok(undefined);
}

/** Who sent an answer, by email, and the words the thread quotes, as a kept signal holds them. */
const KeptAnswer = z.strictObject({ email: z.string(), answer: z.string().exactOptional() });

/**
 * Reads who a signal's answer is from, to keep with it.
 * @param input The signal.
 * @returns The person and the words to quote, or null when no person is named.
 */
function answeredOf(input: SignalInput): ReturnType<typeof jsonb> | null {
  if (input.answeredBy === undefined) return null;
  const quote = quoteOf(input.answer);
  return jsonb({ email: input.answeredBy, ...(quote === undefined ? {} : { answer: quote }) });
}

/** The most characters of a person's answer the thread quotes. */
const longestQuote = 300;

/**
 * Folds a person's answer onto one line and cuts it at a word past the quote's limit.
 * @param text The answer.
 * @returns The line, or undefined when it says nothing.
 */
function quoteOf(text: string | undefined): string | undefined {
  const line = text?.replace(/\s+/g, ' ').trim() ?? '';
  if (line === '') return undefined;
  return line.length <= longestQuote
    ? line
    : `${line.slice(0, longestQuote).replace(/\s+\S*$/, '')}…`;
}

/** A signal a wait consumed. */
export interface ConsumedSignal {
  readonly signalId: string;
  readonly payload: JsonValue;
  /** Who sent the answer, as it was kept, or null when no person is named. */
  readonly answered: JsonValue | null;
}

/**
 * Queues who answered, with their words, to the run's latest thread, once per kept signal, so a refused answer to the same question never silences it, when a wait takes it and the email belongs to an active member; nobody else is named.
 * @param transaction The holder's transaction, in which the wait takes the answer.
 * @param run The run.
 * @param signal The taken signal.
 * @returns Once the update is queued or skipped.
 */
export async function tellAnswered(
  transaction: DatabaseTransaction,
  run: RunId,
  signal: ConsumedSignal,
): Promise<void> {
  const kept = KeptAnswer.safeParse(signal.answered);
  if (!kept.success) return;
  const { email, answer } = kept.data;
  const member = await transaction
    .selectFrom('members')
    .select(['display_name', 'email'])
    .where('email', '=', email)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
  if (member === undefined) return;
  await followThread(transaction, run, `${run}:answered:${signal.signalId}`, {
    kind: 'answered',
    by: { name: member.display_name, email: member.email },
    ...(answer === undefined ? {} : { answer }),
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
 * @returns The signal, or undefined when none is kept.
 */
export async function consumeSignal(
  transaction: DatabaseTransaction,
  wait: { readonly runId: RunId; readonly name: string; readonly stepId: StepId },
): Promise<ConsumedSignal | undefined> {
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
    .returning(['id as signalId', 'payload', 'answered'])
    .executeTakeFirst();
}
