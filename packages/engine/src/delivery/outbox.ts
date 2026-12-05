import { runId, type CallFailure, type Problem, type Result, type RunId } from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import type { Redact } from '@edgar/runtime';
import { sql } from 'kysely';
import { z } from 'zod';
import { failureJson } from '../store/failure';
import { replaying } from '../store/replay';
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

/** A message to deliver once to one subscriber, in order within its lane. */
export interface OutboxInput {
  readonly subscriber: string;
  readonly runId: RunId | null;
  readonly dedupeKey: string;
  readonly payload: JsonValue;
  readonly maxAttempts: number;
}

/** A claimed outbox message: the dedupe key is the idempotency key a sender passes on, and the lease fences its settle. */
export interface OutboxMessage {
  readonly id: string;
  readonly subscriber: string;
  readonly runId: RunId | null;
  readonly dedupeKey: string;
  readonly payload: JsonValue;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly lease: DeliveryLease;
}

/** What a sender reports on success: nothing more, the thread its post opened, or that nobody serves the subscriber, so the message is skipped. */
export type OutboxSent = void | { readonly thread: string } | 'skipped';

interface MessageRow {
  readonly id: string;
  readonly subscriber: string;
  readonly run_id: string | null;
  readonly dedupe_key: string;
  readonly payload: JsonValue;
  readonly attempts: number;
  readonly max_attempts: number;
  readonly lease_epoch: number;
}

/**
 * Writes a message in the transaction of the fact that causes it; a repeat of the same dedupe key is kept once. A replay run's message is never written, so nobody hears of a replay.
 * @param open The caller's transaction.
 * @param message The message.
 * @returns Once the message is stored, or at once for a replay.
 */
export async function enqueue(open: DatabaseTransaction, message: OutboxInput): Promise<void> {
  if (await replaying(open, message.runId)) return;
  await open
    .insertInto('outbox')
    .values({
      subscriber: message.subscriber,
      run_id: message.runId,
      dedupe_key: message.dedupeKey,
      payload: jsonb(message.payload),
      max_attempts: message.maxAttempts,
    })
    .onConflict((conflict) => conflict.columns(['subscriber', 'dedupe_key']).doNothing())
    .execute();
}

/**
 * Marks dead the messages whose sender lapsed after their last attempt, dated now as a settle dates its dead messages.
 * @param open The claim's transaction.
 * @param release The release writing.
 * @returns The dead messages, for their runs' journals.
 */
async function lapsedDead(open: DatabaseTransaction, release: string): Promise<readonly DeadRow[]> {
  const failure = failureJson(noAnswer);
  const dead = await open
    .updateTable('outbox')
    .set({
      status: 'dead',
      lease_token_hash: null,
      lease_expires_at: null,
      last_failure: jsonb(failure),
      ready_at: sql<Date>`now()`,
    })
    .where('status', '=', 'sending')
    .where('lease_expires_at', '<', sql<Date>`now()`)
    .where(sql<boolean>`attempts >= max_attempts`)
    .returning(['id', 'run_id'])
    .execute();
  return dead.map((row) => ({
    lane: 'outbox',
    row: row.id,
    runId: row.run_id === null ? null : runId.parse(row.run_id),
    failure,
    release,
  }));
}

/**
 * Claims the first ready message of each lane that has no earlier message pending or being sent, spending one attempt each; a lapsed send is claimed again.
 * @param open The claim's transaction.
 * @param limit How many messages to claim.
 * @param hash The hash of this claim's lease token.
 * @param release The release writing.
 * @returns The claimed messages, and the ones that ran out of attempts.
 */
async function claim(
  open: DatabaseTransaction,
  limit: number,
  hash: Buffer,
  release: string,
): Promise<Claimed<OutboxMessage>> {
  const dead = await lapsedDead(open, release);
  const claimed = await sql<MessageRow>`
    UPDATE outbox o
    SET status = 'sending', attempts = o.attempts + 1, lease_epoch = o.lease_epoch + 1, lease_token_hash = ${hash}, lease_expires_at = ${deliveryLeaseEnd()}
    FROM (
      SELECT c.id FROM outbox c
      WHERE ((c.status = 'pending' AND c.ready_at <= now()) OR (c.status = 'sending' AND c.lease_expires_at < now()))
        AND NOT EXISTS (
          SELECT 1 FROM outbox e
          WHERE e.subscriber = c.subscriber AND e.run_id IS NOT DISTINCT FROM c.run_id
            AND e.id < c.id AND e.status IN ('pending', 'sending'))
      ORDER BY c.id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ) next
    WHERE o.id = next.id
    RETURNING o.id, o.subscriber, o.run_id, o.dedupe_key, o.payload, o.attempts, o.max_attempts, o.lease_epoch`.execute(
    open,
  );
  const rows = claimed.rows.map((row) => ({
    id: row.id,
    subscriber: row.subscriber,
    runId: row.run_id === null ? null : runId.parse(row.run_id),
    dedupeKey: row.dedupe_key,
    payload: row.payload,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lease: { epoch: row.lease_epoch, tokenHash: hash },
  }));
  return { rows, dead };
}

/**
 * Settles a sent message under its lease: delivered with the thread its post opened, skipped, back in the queue with a backoff, or dead once its attempts are spent.
 * @param open The settle's transaction.
 * @param message The claimed message; its attempts include this one.
 * @param outcome What the send returned.
 * @returns How it settled, a skip counting as delivered, or error_delivery_lease_lost when the lease lapsed and another sender took it.
 */
async function settle(
  open: DatabaseTransaction,
  message: OutboxMessage,
  outcome: Result<OutboxSent, CallFailure>,
): Promise<Result<Settlement, Problem>> {
  const settlement = settlementOf(outcome, message.attempts, message.maxAttempts);
  const failure = outcome.ok ? null : failureJson(outcome.error);
  const sent = outcome.ok ? outcome.value : undefined;
  const skipped = sent === 'skipped';
  const updated = await open
    .updateTable('outbox')
    .set({
      status: settlement === 'retrying' ? 'pending' : skipped ? 'skipped' : settlement,
      thread: typeof sent === 'object' ? sent.thread : null,
      lease_token_hash: null,
      lease_expires_at: null,
      last_failure: failure === null ? null : jsonb(failure),
      delivered_at: settlement === 'delivered' && !skipped ? sql<Date>`now()` : null,
      ready_at: sql<Date>`now() + make_interval(secs => ${settlement === 'retrying' ? retryDelaySeconds(outcome, message.attempts, Math.random, Date.now()) : 0})`,
    })
    .where('id', '=', message.id)
    .where('status', '=', 'sending')
    .where('lease_epoch', '=', message.lease.epoch)
    .where('lease_token_hash', '=', message.lease.tokenHash)
    .executeTakeFirst();
  return finishSettle(updated.numUpdatedRows, settlement, 'outbox', message.id);
}

/**
 * Builds the outbox lane over a sender, which gets each message's payload redacted.
 * @param send Delivers one message, passing its dedupe key on as the idempotency key; it makes one attempt and the lane owns retries.
 * @param release The release writing.
 * @param redact Removes credential values and key shapes from a payload before it is sent.
 * @returns The lane `drain` runs.
 */
export function outboxLane(
  send: (message: OutboxMessage, signal: AbortSignal) => Promise<Result<OutboxSent, CallFailure>>,
  release: string,
  redact: Redact,
): DrainLane<OutboxMessage, OutboxSent> {
  return {
    name: 'outbox',
    release,
    claim: (open, limit, hash) => claim(open, limit, hash, release),
    send: (message, signal) =>
      send({ ...message, payload: z.json().parse(redact(message.payload)) }, signal),
    settle,
  };
}
