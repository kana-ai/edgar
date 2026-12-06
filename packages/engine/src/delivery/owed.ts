import {
  err,
  ok,
  problem,
  runId,
  type CallFailure,
  type FiledCard,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import type { Redact } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { deliveryRetryPolicy } from '../budget/budget';
import { errors } from '../error';
import { failureJson } from '../store/failure';
import {
  deliveryLeaseEnd,
  finishSettle,
  noAnswer,
  retryDelaySeconds,
  settlementOf,
  type Claimed,
  type DeadRow,
  type DeliveryLease,
  type DrainLane,
  type Settlement,
} from './drain';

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

/** A comment Edgar wrote: its id, and the extension of the tracker that holds it, which scopes the id, so the same id on another extension is not Edgar's. */
export interface OwnComment {
  readonly comment: string;
  readonly tracker: string;
}

/** What a write that landed answered: the card a `file` write filed, the comment Edgar wrote, or nothing. */
export type Landed = FiledCard | OwnComment | undefined;

/** The outside system an owed write lands in: `find` says whether this version already landed, with the comment when it knows its id, `write` sends it once and answers with what landed, and `own`, when the system lets Edgar choose a comment's id, names the comment a write will create, before it is sent. */
export interface OwedTarget {
  find(
    write: OwedWrite,
    signal: AbortSignal,
  ): Promise<Result<'present' | 'absent' | OwnComment, CallFailure>>;
  write(write: OwedWrite, signal: AbortSignal): Promise<Result<Landed, CallFailure>>;
  readonly own?: (write: OwedWrite) => OwnComment | undefined;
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
 * Keeps the comment each claimed write will create, for a system that lets Edgar choose its id, in the claim's transaction, so it is known as Edgar's own before it is sent, and stays known when the answer is lost or the write dies after a send that may have landed.
 * @param open The claim's transaction.
 * @param target The outside system.
 * @param writes The claimed writes.
 * @returns Once kept.
 */
async function keepChosen(
  open: DatabaseTransaction,
  target: OwedTarget,
  writes: readonly OwedWrite[],
): Promise<void> {
  const chosen = writes.flatMap((write) => target.own?.(write) ?? []);
  if (chosen.length === 0) return;
  await open
    .insertInto('own_comments')
    .values(chosen.map(({ comment, tracker }) => ({ comment, tracker })))
    .onConflict((conflict) => conflict.columns(['tracker', 'comment']).doNothing())
    .execute();
}

/**
 * Claims ready owed writes and any whose sender's lease lapsed, spending one attempt each; only the oldest unsettled write of each target is eligible (ids are time-ordered), so writes to one target land in order while targets run in parallel. The send marks each possibly sent when it renews the lease. The comment a claimed write will create under an id Edgar chooses is kept as Edgar's own before it is sent.
 * @param open The claim's transaction.
 * @param limit How many writes to claim.
 * @param hash The hash of this claim's lease token.
 * @param context The release writing, and the outside system.
 * @param context.release The release writing.
 * @param context.target The outside system.
 * @returns The claimed writes, with whether an earlier send may have landed, and the ones that ran out of attempts.
 */
async function claim(
  open: DatabaseTransaction,
  limit: number,
  hash: Buffer,
  context: { readonly release: string; readonly target: OwedTarget },
): Promise<Claimed<OwedWrite>> {
  const { release, target } = context;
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
  await keepChosen(open, target, rows);
  return { rows, dead };
}

/**
 * Sends one owed write; one that may have landed before is looked up first, and sent again only when absent.
 * shortcut: a comment read back by a tracker that finds it only by its marker, as GitHub does, comes back with no id, so it is known as Edgar's own by its marker alone; answer with the id there too if such a tracker ever drops its marker.
 * @param target The outside system.
 * @param write The claimed write.
 * @param signal Stops the send.
 * @returns What landed once this version is in place, a comment with its id when it is known, or the failure.
 */
async function send(
  target: OwedTarget,
  write: OwedWrite,
  signal: AbortSignal,
): Promise<Result<Landed, CallFailure>> {
  if (write.possiblySent) {
    const found = await target.find(write, signal);
    if (!found.ok) return found;
    if (found.value !== 'absent') return ok(found.value === 'present' ? undefined : found.value);
  }
  return target.write(write, signal);
}

/**
 * Keeps the id of a comment Edgar wrote, so every feed of its tracker's extension, on any mount and with any key, skips it as Edgar's own.
 * @param open The settle's transaction.
 * @param landed What the send answered.
 * @returns Once kept, or at once when no comment id came back.
 */
async function keepComment(open: DatabaseTransaction, landed: Landed): Promise<void> {
  if (landed === undefined || !('comment' in landed)) return;
  await open
    .insertInto('own_comments')
    .values({ comment: landed.comment, tracker: landed.tracker })
    .onConflict((conflict) => conflict.columns(['tracker', 'comment']).doNothing())
    .execute();
}

/**
 * Settles a sent write under its lease, keeping the id of a comment it wrote; a version owed during the send stays owed and goes out next, and a temporary failure on the last attempt is recorded as exhausted.
 * @param open The settle's transaction.
 * @param write The claimed write; its attempts include this one.
 * @param outcome What the send returned.
 * @returns How it settled, or error_delivery_lease_lost when another sender holds the row.
 */
async function settle(
  open: DatabaseTransaction,
  write: OwedWrite,
  outcome: Result<Landed, CallFailure>,
): Promise<Result<Settlement, Problem>> {
  if (outcome.ok) await keepComment(open, outcome.value);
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
      ready_at: sql<Date>`now() + make_interval(secs => ${settlement === 'retrying' ? retryDelaySeconds(outcome, write.attempts, Math.random, Date.now()) : 0})`,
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
 * Builds the owed-writes lane over an outside system, which gets each write's desired state redacted, both to look it up and to write it.
 * @param target The outside system; it makes one attempt per call and the lane owns retries.
 * @param release The release writing.
 * @param redact Removes credential values and key shapes from a desired state before it is sent.
 * @returns The lane `drain` runs.
 */
export function owedLane(
  target: OwedTarget,
  release: string,
  redact: Redact,
): DrainLane<OwedWrite, Landed> {
  return {
    name: 'owed_writes',
    release,
    claim: (open, limit, hash) => claim(open, limit, hash, { release, target }),
    send: (write, signal) =>
      send(target, { ...write, desired: z.json().parse(redact(write.desired)) }, signal),
    settle,
  };
}
