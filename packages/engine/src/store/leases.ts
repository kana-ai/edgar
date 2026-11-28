import { createHash, randomBytes } from 'node:crypto';
import {
  err,
  leaseToken,
  ok,
  problem,
  type Epoch,
  type LeaseToken,
  type Problem,
  type Result,
  type RunId,
  type WorkerId,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { errors } from '../error';

/** How long a run lease lasts; the holder renews it when a third remains. */
export const leaseSeconds = 30;

/** The longest a remote call may run under one lease; a reaped run waits at least this long before another holder may call again. */
export const callCapSeconds = leaseSeconds / 2;

/** How long before its lease ends a holder stops starting calls. */
export const callMarginSeconds = 5;

/** What a lease holder keeps in memory to prove it still holds the run. */
export interface Fence {
  readonly runId: RunId;
  readonly workerId: WorkerId;
  readonly epoch: Epoch;
  readonly token: LeaseToken;
}

/**
 * Builds the refusal a holder gets once its lease is gone.
 * @param fence The holder's fence.
 * @returns error_lease_lost.
 */
export function leaseLost(fence: Fence): Problem {
  return problem(errors, 'error_lease_lost', { run: fence.runId, epoch: fence.epoch });
}

/**
 * Makes a new lease token: 32 random bytes that never leave the holder's memory.
 * @returns The token in base64url.
 */
export function newLeaseToken(): LeaseToken {
  return leaseToken.parse(randomBytes(32).toString('base64url'));
}

/**
 * Hashes a lease token; only this hash is ever stored or compared in SQL.
 * @param token The token.
 * @returns The 32-byte sha256 of the token's bytes.
 */
export function tokenHash(token: LeaseToken): Buffer {
  return createHash('sha256').update(Buffer.from(token, 'base64url')).digest();
}

/**
 * Writes the lease of a run just claimed, replacing any earlier holder's row.
 * @param transaction The claim's transaction.
 * @param fence The new holder, epoch and token.
 * @returns Once the lease row is written.
 */
export async function holdLease(transaction: DatabaseTransaction, fence: Fence): Promise<void> {
  const hash = tokenHash(fence.token);
  await transaction
    .insertInto('leases')
    .values({
      kind: 'run',
      subject_id: fence.runId,
      worker_id: fence.workerId,
      epoch: fence.epoch,
      token_hash: hash,
      expires_at: sql<Date>`now() + make_interval(secs => ${leaseSeconds})`,
    })
    .onConflict((conflict) =>
      conflict.columns(['kind', 'subject_id']).doUpdateSet({
        worker_id: fence.workerId,
        epoch: fence.epoch,
        token_hash: hash,
        expires_at: sql<Date>`now() + make_interval(secs => ${leaseSeconds})`,
        acquired_at: sql<Date>`now()`,
      }),
    )
    .execute();
}

/**
 * Renews a run lease and reads the cancel flag in the same statement.
 * @param transaction The renewal's transaction.
 * @param fence The holder's fence.
 * @returns Whether a cancel was requested, or error_lease_lost.
 */
export async function renewLease(
  transaction: DatabaseTransaction,
  fence: Fence,
): Promise<Result<{ readonly cancelRequested: boolean }, Problem>> {
  const row = await transaction
    .updateTable('leases')
    .set({ expires_at: sql<Date>`now() + make_interval(secs => ${leaseSeconds})` })
    .where('kind', '=', 'run')
    .where('subject_id', '=', fence.runId)
    .where('epoch', '=', fence.epoch)
    .where('token_hash', '=', tokenHash(fence.token))
    .returning((builder) =>
      builder
        .selectFrom('runs')
        .select('runs.cancel_requested_at')
        .where('runs.id', '=', fence.runId)
        .as('cancel_requested_at'),
    )
    .executeTakeFirst();
  if (row === undefined) return err(leaseLost(fence));
  return ok({ cancelRequested: row.cancel_requested_at !== null });
}

/**
 * Deletes the holder's own lease, fenced by epoch and token.
 * @param transaction The holder's last commit's transaction.
 * @param fence The holder's fence.
 * @returns Nothing, or error_lease_lost when the lease is no longer this holder's.
 */
export async function releaseLease(
  transaction: DatabaseTransaction,
  fence: Fence,
): Promise<Result<void, Problem>> {
  const deleted = await transaction
    .deleteFrom('leases')
    .where('kind', '=', 'run')
    .where('subject_id', '=', fence.runId)
    .where('epoch', '=', fence.epoch)
    .where('token_hash', '=', tokenHash(fence.token))
    .executeTakeFirst();
  return deleted.numDeletedRows === 0n ? err(leaseLost(fence)) : ok(undefined);
}
