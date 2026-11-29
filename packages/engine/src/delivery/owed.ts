import {
  err,
  ok,
  problem,
  runId,
  type CallFailure,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { redactor } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { backoffSeconds, deliveryRetryPolicy } from '../budget/budget';
import { errors } from '../error';
import { failureJson } from '../store/guard';
import {
  deliveryLeaseEnd,
  finishSettle,
  noAnswer,
  settlementOf,
  type Claimed,
  type DeadRow,
  type DeliveryLease,
  type DrainLane,
  type Settlement,
} from './drain';

/** Redacts every key shape, such as a GitHub token or a Slack token, from what Edgar writes outward. */
const keyShapesOnly = redactor([]);

/**
 * Copies what Edgar is about to write outward with every key shape redacted, so neither the outside system nor the database keeps one.
 * shortcut: key shapes only, not the worker's own credential values, which the lanes do not hold; pass those values once delivery knows them.
 * @param value The text or JSON to write.
 * @returns The redacted copy.
 */
export function outward(value: JsonValue): JsonValue {
  return z.json().parse(keyShapesOnly(value));
}

/** The state one slot of an outside object should converge to, and for a reply, the upstream comment it answers. */
export interface OwedInput {
  readonly extension: string;
  readonly target: string;
  readonly slot: string;
  readonly desired: JsonValue;
  readonly runId: RunId | null;
  readonly parentId?: string;
}

/** A claimed owed write: the desired state and version read at claim time, the upstream comment a reply answers, the attempts spent with this one, and the lease its settle is fenced by. */
export interface OwedWrite {
  readonly id: string;
  readonly extension: string;
  readonly target: string;
  readonly slot: string;
  readonly desired: JsonValue;
  readonly parentId?: string;
  readonly version: number;
  readonly runId: RunId | null;
  readonly attempts: number;
  readonly possiblySent: boolean;
  readonly lease: DeliveryLease;
}

/** The outside system an owed write lands in: `find` says whether this version already landed, `write` sends it once. */
export interface OwedTarget {
  find(write: OwedWrite, signal: AbortSignal): Promise<Result<'present' | 'absent', CallFailure>>;
  write(write: OwedWrite, signal: AbortSignal): Promise<Result<void, CallFailure>>;
}

/** The row status each settlement leaves when no newer version was owed during the send. */
const statusOf = {
  delivered: 'settled',
  retrying: 'owed',
  dead: 'failed',
} as const satisfies Record<Settlement, 'owed' | 'settled' | 'failed'>;

interface OwedRow {
  readonly id: string;
  readonly extension: string;
  readonly target: string;
  readonly slot: string;
  readonly desired: JsonValue;
  readonly version: number;
  readonly run_id: string | null;
  readonly attempts: number;
  readonly lease_epoch: number;
  readonly possibly_sent: boolean;
  readonly parent_id: string | null;
}

/**
 * Owes a slot its latest desired state, and for a reply the comment it answers, in the caller's transaction; owing again bumps the version, so an older send never wins, and a slot owed again after it settled or failed gets a new id, which queues it behind its target's earlier writes.
 * @param open The caller's transaction.
 * @param write The slot and its desired state.
 * @returns Once the write is owed.
 */
export async function owe(open: DatabaseTransaction, write: OwedInput): Promise<void> {
  await open
    .insertInto('owed_writes')
    .values({
      extension: write.extension,
      target: write.target,
      slot: write.slot,
      desired: jsonb(outward(write.desired)),
      run_id: write.runId,
      parent_id: write.parentId ?? null,
    })
    .onConflict((conflict) =>
      conflict.columns(['extension', 'target', 'slot']).doUpdateSet({
        id: sql<string>`CASE WHEN owed_writes.status IN ('settled', 'failed') THEN uuidv7() ELSE owed_writes.id END`,
        desired: (row) => row.ref('excluded.desired'),
        run_id: (row) => row.ref('excluded.run_id'),
        parent_id: (row) => row.ref('excluded.parent_id'),
        version: sql<number>`owed_writes.version + 1`,
        status: sql<
          'owed' | 'sending'
        >`CASE WHEN owed_writes.status = 'sending' THEN 'sending' ELSE 'owed' END`,
        attempts: sql<number>`CASE WHEN owed_writes.status = 'sending' THEN owed_writes.attempts ELSE 0 END`,
        ready_at: sql<Date>`now()`,
        updated_at: sql<Date>`now()`,
      }),
    )
    .execute();
}

/**
 * Marks failed the writes whose sender lapsed after their last attempt.
 * @param open The claim's transaction.
 * @param release The release writing.
 * @returns The failed writes, for their runs' journals.
 */
async function lapsedDead(open: DatabaseTransaction, release: string): Promise<readonly DeadRow[]> {
  const failure = failureJson(noAnswer);
  const dead = await open
    .updateTable('owed_writes')
    .set({
      status: 'failed',
      lease_token_hash: null,
      lease_expires_at: null,
      last_failure: jsonb(failure),
      updated_at: sql<Date>`now()`,
    })
    .where('status', '=', 'sending')
    .where('lease_expires_at', '<', sql<Date>`now()`)
    .where('attempts', '>=', deliveryRetryPolicy.attempts)
    .returning(['id', 'run_id'])
    .execute();
  return dead.map((row) => ({
    lane: 'owed_writes',
    row: row.id,
    runId: row.run_id === null ? null : runId.parse(row.run_id),
    failure,
    release,
  }));
}

/**
 * Claims ready owed writes and any whose sender's lease lapsed, spending one attempt each; only the oldest unsettled write of each target is eligible (ids are time-ordered), so writes to one target land in order while targets run in parallel. The send marks each possibly sent when it renews the lease.
 * @param open The claim's transaction.
 * @param limit How many writes to claim.
 * @param hash The hash of this claim's lease token.
 * @param release The release writing.
 * @returns The claimed writes, with whether an earlier send may have landed, and the ones that ran out of attempts.
 */
async function claim(
  open: DatabaseTransaction,
  limit: number,
  hash: Buffer,
  release: string,
): Promise<Claimed<OwedWrite>> {
  const dead = await lapsedDead(open, release);
  const claimed = await sql<OwedRow>`
    UPDATE owed_writes o
    SET status = 'sending', attempts = o.attempts + 1, lease_epoch = o.lease_epoch + 1, lease_token_hash = ${hash},
        lease_expires_at = ${deliveryLeaseEnd()}, updated_at = now()
    FROM (
      SELECT c.id FROM owed_writes c
      WHERE c.id IN (
        SELECT DISTINCT ON (h.extension, h.target) h.id FROM owed_writes h
        WHERE h.status IN ('owed', 'sending')
        ORDER BY h.extension, h.target, h.id
      )
      AND ((c.status = 'owed' AND c.ready_at <= now()) OR (c.status = 'sending' AND c.lease_expires_at < now()))
      ORDER BY c.ready_at, c.id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ) next
    WHERE o.id = next.id
    RETURNING o.id, o.extension, o.target, o.slot, o.desired, o.version, o.run_id, o.attempts, o.lease_epoch, o.possibly_sent, o.parent_id`.execute(
    open,
  );
  const rows = claimed.rows.map((row) => ({
    id: row.id,
    extension: row.extension,
    target: row.target,
    slot: row.slot,
    desired: row.desired,
    ...(row.parent_id === null ? {} : { parentId: row.parent_id }),
    version: row.version,
    runId: row.run_id === null ? null : runId.parse(row.run_id),
    attempts: row.attempts,
    possiblySent: row.possibly_sent,
    lease: { epoch: row.lease_epoch, tokenHash: hash },
  }));
  return { rows, dead };
}

/**
 * Sends one owed write; one that may have landed before is looked up first, and sent again only when absent.
 * @param target The outside system.
 * @param write The claimed write.
 * @param signal Stops the send.
 * @returns Nothing once this version is in place, or the failure.
 */
async function send(
  target: OwedTarget,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  if (write.possiblySent) {
    const found = await target.find(write, signal);
    if (!found.ok) return found;
    if (found.value === 'present') return ok(undefined);
  }
  return target.write(write, signal);
}

/**
 * Settles a sent write under its lease; a version owed during the send stays owed and goes out next, and a temporary failure on the last attempt is recorded as exhausted.
 * @param open The settle's transaction.
 * @param write The claimed write; its attempts include this one.
 * @param outcome What the send returned.
 * @returns How it settled, or error_delivery_lease_lost when another sender holds the row.
 */
async function settle(
  open: DatabaseTransaction,
  write: OwedWrite,
  outcome: Result<void, CallFailure>,
): Promise<Result<Settlement, Problem>> {
  const settlement = settlementOf(outcome, write.attempts, deliveryRetryPolicy.attempts);
  const spent = settlement === 'dead' && !outcome.ok && outcome.error.retry === 'temporary';
  const failure = outcome.ok
    ? null
    : failureJson(spent ? { ...outcome.error, retry: 'exhausted' } : outcome.error);
  const same = sql<boolean>`version = ${write.version}`;
  const updated = await open
    .updateTable('owed_writes')
    .set({
      status: sql<
        'owed' | 'settled' | 'failed'
      >`CASE WHEN ${same} THEN ${statusOf[settlement]} ELSE 'owed' END`,
      delivered_version: sql<number>`greatest(delivered_version, ${outcome.ok ? write.version : 0})`,
      attempts: sql<number>`CASE WHEN ${same} AND ${!outcome.ok} THEN attempts ELSE 0 END`,
      possibly_sent: !outcome.ok && outcome.error.progress !== 'not_sent',
      lease_token_hash: null,
      lease_expires_at: null,
      last_failure: failure === null ? null : jsonb(failure),
      ready_at: sql<Date>`now() + make_interval(secs => ${settlement === 'retrying' ? backoffSeconds(write.attempts, deliveryRetryPolicy, Math.random) : 0})`,
      updated_at: sql<Date>`now()`,
    })
    .where('id', '=', write.id)
    .where('status', '=', 'sending')
    .where('lease_epoch', '=', write.lease.epoch)
    .where('lease_token_hash', '=', write.lease.tokenHash)
    .executeTakeFirst();
  return finishSettle(updated.numUpdatedRows, settlement, 'owed_writes', write.id);
}

/** Where a resent write stands: owed again, or as it already was when it had not failed. */
export interface ResentWrite {
  readonly id: string;
  readonly status: 'owed' | 'sending' | 'settled' | 'failed';
}

/**
 * Owes a failed write again under the same id and version, so its operation marker is the one the first send carried; it is marked possibly sent, so the drain reads the tracker back before any send and a write that landed is settled, never posted twice. A write that has not failed is left as it is, so a repeat finds it owed, sending or settled.
 * @param open The caller's transaction.
 * @param id The owed write's id.
 * @returns Where the write stands, or error_owed_not_found.
 */
export async function resendOwed(
  open: DatabaseTransaction,
  id: string,
): Promise<Result<ResentWrite, Problem>> {
  const resent = await open
    .updateTable('owed_writes')
    .set({
      status: 'owed',
      attempts: 0,
      possibly_sent: true,
      ready_at: sql<Date>`now()`,
      updated_at: sql<Date>`now()`,
    })
    .where('id', '=', id)
    .where('status', '=', 'failed')
    .returning(['id', 'status'])
    .executeTakeFirst();
  const found =
    resent ??
    (await open
      .selectFrom('owed_writes')
      .select(['id', 'status'])
      .where('id', '=', id)
      .executeTakeFirst());
  return found === undefined
    ? err(problem(errors, 'error_owed_not_found', { write: id }))
    : ok({ id: found.id, status: found.status });
}

/**
 * Builds the owed-writes lane over an outside system.
 * @param target The outside system; it makes one attempt per call and the lane owns retries.
 * @param release The release writing.
 * @returns The lane `drain` runs.
 */
export function owedLane(target: OwedTarget, release: string): DrainLane<OwedWrite> {
  return {
    name: 'owed_writes',
    release,
    claim: (open, limit, hash) => claim(open, limit, hash, release),
    send: (write, signal) => send(target, write, signal),
    settle,
  };
}
