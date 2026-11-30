import { epoch, err, ok, problem, runId, type Problem, type Result, type RunId } from '@edgar/core';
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
 * Chooses where a run with a dead holder goes: cancelled when asked, parked when the crash is charged to it and its crash budget is spent, otherwise back to the queue.
 * @param run Whether a cancel was requested, how many internal retries the run spent, and whether this crash is charged to it.
 * @param random A source of numbers from 0 up to 1, for the backoff.
 * @returns The target state.
 */
export function reapTarget(
  run: {
    readonly cancelRequested: boolean;
    readonly internalRetries: number;
    readonly charged: boolean;
  },
  random: () => number,
): ReapTarget {
  if (run.cancelRequested) return { to: 'cancelled' };
  if (run.charged && run.internalRetries >= internalRetryBudget) return { to: 'parked' };
  return {
    to: 'pending',
    afterSeconds: Math.max(
      backoffSeconds(run.internalRetries + 1, defaultRetryPolicy, random),
      callCapSeconds,
    ),
  };
}

/**
 * Whether a crash is charged to a run whose holder died: when its worker marked it crashed, or marked no run at all, as when the process was killed; a run its worker did not mark while marking another was only beside the run that crashed.
 * @param open The lease's own transaction.
 * @param id The run.
 * @param leaseEpoch The epoch the dead holder held it at.
 * @returns True when the crash spends the run's crash budget.
 */
async function charged(open: DatabaseTransaction, id: RunId, leaseEpoch: number): Promise<boolean> {
  const found = await sql<{ readonly charged: boolean }>`
    SELECT EXISTS (
        SELECT 1 FROM step_events
        WHERE run_id = ${id} AND epoch = ${leaseEpoch} AND type = 'run_crashed'
      ) OR NOT EXISTS (
        SELECT 1 FROM step_events e JOIN leases l ON e.data->>'worker' = l.worker_id::text
        WHERE l.kind = 'run' AND l.subject_id = ${id} AND l.epoch = ${leaseEpoch}
          AND e.type = 'run_crashed' AND e.at > now() - interval '1 day'
      ) AS charged`.execute(open);
  return found.rows[0]?.charged ?? true;
}

/**
 * Reaps one expired lease: moves its run under an epoch bump, then deletes the lease only if it is still expired; the crash spends the run's crash budget only when it is charged to it.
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
    const charge = await charged(open, id, lease.epoch);
    const target = reapTarget(
      {
        cancelRequested: run.cancel_requested_at !== null,
        internalRetries: run.internal_retries,
        charged: charge,
      },
      options.random,
    );
    const spent = run.internal_retries + (charge ? 1 : 0);
    const step = target.to === 'cancelled' ? await unfinishedStep(open, id) : undefined;
    const moved = await commit(open, {
      runId: id,
      actor: { kind: 'engine', id: 'reaper', epoch: epoch.parse(run.epoch) },
      release: options.release,
      run: { from: run.status, to: target.to, set: patchOf(target, spent) },
      ...(step === undefined ? {} : { step: { ...step, to: 'cancelled' } }),
      event: {
        type: eventOf(target),
        data: { leaseEpoch: lease.epoch, internalRetries: run.internal_retries, charged: charge },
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
 * @param spent The retries spent, this crash included when it is charged.
 * @returns The patch.
 */
function patchOf(target: ReapTarget, spent: number): RunPatch {
  switch (target.to) {
    case 'cancelled':
      return {};
    case 'parked':
      return { park_reason: 'crash_budget' };
    case 'pending':
      return {
        internal_retries: spent,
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
 * Reads the run leases whose holder let them expire: the stranded runs the reaper moves.
 * @param reader The typed database.
 * @returns The query, to select from.
 */
export function expiredRunLeases(reader: Database) {
  return reader
    .selectFrom('leases')
    .where('kind', '=', 'run')
    .where('expires_at', '<', sql<Date>`now()`);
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
    expiredRunLeases(reader)
      .select(['subject_id', 'epoch'])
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
      if (!moved.ok) return moved;
      await tellCancelled(open, id);
      return ok(undefined);
    });
    if (!outcome.ok && 'retry' in outcome.error) return err(outcome.error);
    cancelled += outcome.ok ? 1 : 0;
  }
  return ok(cancelled);
}
