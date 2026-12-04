import {
  epoch,
  err,
  ok,
  problem,
  stepId,
  type Problem,
  type Result,
  type RunId,
  type StepId,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { tellCancelled } from '../delivery/endings';
import { errors } from '../error';
import { notifyWake } from '../scheduler/wake';
import { append, commit } from './guard';

/** Who cancels: a member, by member id or local for the local principal, or a feeder, by its feed's name, when the card was closed upstream. */
export interface Canceller {
  readonly kind: 'member' | 'feeder';
  readonly id: string;
}

/** What the canceller asks along with the cancel: why, as they said it, kept in the journal, and whether no one is told, for clearing out old runs without a word to their cards, threads or starters. */
export interface CancelAsk {
  readonly reason?: string;
  readonly quiet?: boolean;
}

/** What a cancel did: cancelled now, asked the running holder to stop, or found the run already finished. */
export type CancelReceipt =
  | { readonly state: 'cancelled' }
  | { readonly state: 'requested' }
  | { readonly state: 'already_finished'; readonly status: 'succeeded' | 'failed' | 'cancelled' };

/**
 * Writes what a cancel asked as its journal entry keeps it: the reason when given, and quiet only when set.
 * @param ask What the canceller asked.
 * @returns The journal data.
 */
function journalOf(ask: CancelAsk): { readonly reason?: string; readonly quiet?: true } {
  return {
    ...(ask.reason === undefined ? {} : { reason: ask.reason }),
    ...(ask.quiet === true ? { quiet: true } : {}),
  };
}

/**
 * Cancels a run, telling its latest thread once unless asked to be quiet; idempotent, and a running run is asked to stop at its next check, which tells the thread then.
 * @param transaction The caller's transaction.
 * @param runId The run.
 * @param by Who cancels; a member's role check is the caller's.
 * @param release The release writing.
 * @param ask Why, as the person said it, and whether no one is told; both kept in the journal, where the ending reads them.
 * @returns The receipt, or error_run_not_found.
 */
export async function cancelRun(
  transaction: DatabaseTransaction,
  runId: RunId,
  by: Canceller,
  release: string,
  ask: CancelAsk = {},
): Promise<Result<CancelReceipt, Problem>> {
  const said = journalOf(ask);
  const run = await transaction
    .selectFrom('runs')
    .select(['status', 'epoch', 'cancel_requested_at'])
    .where('id', '=', runId)
    .forUpdate()
    .executeTakeFirst();
  if (run === undefined) return err(problem(errors, 'error_run_not_found', { run: runId }));
  const status = run.status;
  if (status === 'succeeded' || status === 'failed' || status === 'cancelled')
    return ok({ state: 'already_finished', status });
  if (status === 'running') {
    if (run.cancel_requested_at !== null) return ok({ state: 'requested' });
    await transaction
      .updateTable('runs')
      .set({ cancel_requested_at: sql<Date>`now()` })
      .where('id', '=', runId)
      .execute();
    const asked = await append(transaction, {
      runId,
      actor: by,
      release,
      event: { type: 'run_cancel_requested', data: said },
    });
    if (!asked.ok) return asked;
    await notifyWake(transaction);
    return ok({ state: 'requested' });
  }
  const step = await unfinishedStep(transaction, runId);
  const cancelled = await commit(transaction, {
    runId,
    actor: { ...by, epoch: epoch.parse(run.epoch) },
    release,
    run: {
      from: status,
      to: 'cancelled',
      set: { waiting_on: null, wait_signal: null, park_reason: null },
    },
    ...(step === undefined ? {} : { step: { ...step, to: 'cancelled' } }),
    event: { type: 'run_cancelled', data: { by: by.id, ...said } },
  });
  if (!cancelled.ok) return cancelled;
  await closeCancelled(transaction, runId);
  return ok({ state: 'cancelled' });
}

/**
 * Finishes a cancel that did not wait on a holder: tells the run's latest thread once and drops the run's lease.
 * @param transaction The cancel's transaction.
 * @param runId The cancelled run.
 * @returns Once told and dropped.
 */
async function closeCancelled(transaction: DatabaseTransaction, runId: RunId): Promise<void> {
  await tellCancelled(transaction, runId);
  await transaction
    .deleteFrom('leases')
    .where('kind', '=', 'run')
    .where('subject_id', '=', runId)
    .execute();
}

/**
 * The step a run has not finished, if any; a cancel moves it to cancelled in the same commit.
 * @param transaction The caller's transaction, which holds the run's row lock.
 * @param runId The run.
 * @returns The step and the state it is in, or undefined.
 */
export async function unfinishedStep(
  transaction: DatabaseTransaction,
  runId: RunId,
): Promise<
  { readonly id: StepId; readonly from: 'pending' | 'running' | 'waiting' | 'unknown' } | undefined
> {
  const row = await transaction
    .selectFrom('steps')
    .select(['id', 'status'])
    .where('run_id', '=', runId)
    .where('status', 'in', ['pending', 'running', 'waiting', 'unknown'])
    .orderBy('seq', 'desc')
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const from = row.status;
  if (from !== 'pending' && from !== 'running' && from !== 'waiting' && from !== 'unknown')
    throw new Error(`step ${row.id} read as unfinished is ${from}`);
  return { id: stepId.parse(row.id), from };
}
