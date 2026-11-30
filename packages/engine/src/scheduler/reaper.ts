import { epoch, err, ok, problem, runId, type Problem, type Result } from '@edgar/core';
import {
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import { backoffSeconds, defaultRetryPolicy, internalRetryBudget } from '../budget/budget';
import { tellCancelled, tellEnded } from '../delivery/endings';
import type { RunPage } from '../delivery/notify';
import { errors } from '../error';
import { unfinishedStep } from '../store/cancel';
import { commit, type RunPatch } from '../store/guard';
import { callCapSeconds } from '../store/leases';

/** Where the reaper sends a run whose holder's lease expired. */
export type ReapTarget =
  | { readonly to: 'cancelled' }
  | { readonly to: 'parked' }
  | { readonly to: 'pending'; readonly afterSeconds: number };

/** What one reaper pass needs. */
export interface ReapOptions {
  readonly release: string;
  readonly limit: number;
  readonly random: () => number;
  readonly runPage?: RunPage;
}

/** An expired run lease: its run and the epoch it was taken at. */
export interface ExpiredLease {
  readonly subject_id: string;
  readonly epoch: number;
}

/**
 * Chooses where a run with a dead holder goes: cancelled when asked, parked when its crash budget is spent, otherwise back to the queue.
 * @param run Whether a cancel was requested and how many internal retries the run spent.
 * @param random A source of numbers from 0 up to 1, for the backoff.
 * @returns The target state.
 */
export function reapTarget(
  run: { readonly cancelRequested: boolean; readonly internalRetries: number },
  random: () => number,
): ReapTarget {
  if (run.cancelRequested) return { to: 'cancelled' };
  if (run.internalRetries >= internalRetryBudget) return { to: 'parked' };
  return {
    to: 'pending',
    afterSeconds: Math.max(
      backoffSeconds(run.internalRetries + 1, defaultRetryPolicy, random),
      callCapSeconds,
    ),
  };
}

/**
 * Reaps one expired lease: moves its run under an epoch bump, then deletes the lease only if it is still expired.
 * @param open The lease's own transaction.
 * @param lease The expired lease.
 * @param options The release and random source.
 * @returns Nothing, or a refusal that rolls the transaction back when the run moved or the lease was renewed.
 */
export async function reapLease(
  open: DatabaseTransaction,
  lease: ExpiredLease,
  options: ReapOptions,
): Promise<Result<void, Problem>> {
  const id = runId.parse(lease.subject_id);
  const run = await open
    .selectFrom('runs')
    .select(['status', 'epoch', 'internal_retries', 'cancel_requested_at'])
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirstOrThrow();
  if (run.status === 'claimed' || run.status === 'running') {
    const target = reapTarget(
      { cancelRequested: run.cancel_requested_at !== null, internalRetries: run.internal_retries },
      options.random,
    );
    const step = target.to === 'cancelled' ? await unfinishedStep(open, id) : undefined;
    const moved = await commit(open, {
      runId: id,
      actor: { kind: 'engine', id: 'reaper', epoch: epoch.parse(run.epoch) },
      release: options.release,
      run: { from: run.status, to: target.to, set: patchOf(target, run.internal_retries) },
      ...(step === undefined ? {} : { step: { ...step, to: 'cancelled' } }),
      event: {
        type: eventOf(target),
        data: { leaseEpoch: lease.epoch, internalRetries: run.internal_retries },
      },
    });
    if (!moved.ok) return moved;
    if (target.to === 'parked') await tellEnded(open, id, 'crashed', options.runPage);
    if (target.to === 'cancelled') await tellCancelled(open, id);
  }
  const deleted = await open
    .deleteFrom('leases')
    .where('kind', '=', 'run')
    .where('subject_id', '=', id)
    .where('epoch', '=', lease.epoch)
    .where('expires_at', '<', sql<Date>`now()`)
    .executeTakeFirst();
  return deleted.numDeletedRows === 1n
    ? ok(undefined)
    : err(problem(errors, 'error_lease_renewed', { run: id }));
}

/**
 * The run columns a reap sets beside the state.
 * @param target Where the run goes.
 * @param internalRetries The retries spent before this crash.
 * @returns The patch.
 */
function patchOf(target: ReapTarget, internalRetries: number): RunPatch {
  switch (target.to) {
    case 'cancelled':
      return {};
    case 'parked':
      return { park_reason: 'crash_budget' };
    case 'pending':
      return {
        internal_retries: internalRetries + 1,
        ready_at: sql<Date>`now() + make_interval(secs => ${target.afterSeconds})`,
      };
    default:
      target satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * The journal event of a reap.
 * @param target Where the run goes.
 * @returns run_cancelled, run_parked or run_requeued.
 */
function eventOf(target: ReapTarget): 'run_cancelled' | 'run_parked' | 'run_requeued' {
  switch (target.to) {
    case 'cancelled':
      return 'run_cancelled';
    case 'parked':
      return 'run_parked';
    case 'pending':
      return 'run_requeued';
    default:
      target satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * One reaper pass: every expired run lease, oldest subject first, each in its own transaction.
 * @param database The typed database.
 * @param options The release, how many leases to take, and the random source.
 * @returns How many runs were reaped, or the database failure that stopped the pass.
 */
export async function reap(
  database: Database,
  options: ReapOptions,
): Promise<Result<{ readonly reaped: number }, DatabaseFailure>> {
  const expired = await read(database, (reader) =>
    reader
      .selectFrom('leases')
      .select(['subject_id', 'epoch'])
      .where('kind', '=', 'run')
      .where('expires_at', '<', sql<Date>`now()`)
      .orderBy('subject_id')
      .limit(options.limit)
      .execute(),
  );
  if (!expired.ok) return expired;
  let reaped = 0;
  for (const lease of expired.value) {
    const outcome = await transaction(database, (open) => reapLease(open, lease, options));
    if (!outcome.ok && 'retry' in outcome.error) return err(outcome.error);
    reaped += outcome.ok ? 1 : 0;
  }
  const flagged = await cancelFlagged(database, options);
  return flagged.ok ? ok({ reaped: reaped + flagged.value }) : flagged;
}

/**
 * Cancels pending runs a cancel was asked for while they were held; the claim skips them, so nothing else would.
 * @param database The typed database.
 * @param options The release and how many runs to take.
 * @returns How many runs were cancelled, or the database failure that stopped the pass.
 */
async function cancelFlagged(
  database: Database,
  options: ReapOptions,
): Promise<Result<number, DatabaseFailure>> {
  const flagged = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select('id')
      .where('status', '=', 'pending')
      .where('cancel_requested_at', 'is not', null)
      .limit(options.limit)
      .execute(),
  );
  if (!flagged.ok) return flagged;
  let cancelled = 0;
  for (const row of flagged.value) {
    const id = runId.parse(row.id);
    const outcome = await transaction(database, async (open) => {
      const run = await open
        .selectFrom('runs')
        .select('epoch')
        .where('id', '=', id)
        .where('status', '=', 'pending')
        .forUpdate()
        .executeTakeFirst();
      if (run === undefined) return ok(undefined);
      const step = await unfinishedStep(open, id);
      const moved = await commit(open, {
        runId: id,
        actor: { kind: 'engine', id: 'reaper', epoch: epoch.parse(run.epoch) },
        release: options.release,
        run: { from: 'pending', to: 'cancelled' },
        ...(step === undefined ? {} : { step: { ...step, to: 'cancelled' } }),
        event: { type: 'run_cancelled', data: { requested: true } },
      });
      return moved.ok ? ok(undefined) : moved;
    });
    if (!outcome.ok && 'retry' in outcome.error) return err(outcome.error);
    cancelled += outcome.ok ? 1 : 0;
  }
  return ok(cancelled);
}
