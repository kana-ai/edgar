import {
  err,
  ok,
  problem,
  silenceReason,
  upstreamId,
  type CallFailure,
  type Feeder,
  type Result,
  type RunId,
  type Silence,
} from '@edgar/core';
import { transaction, type Database, type DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { deliveryRetryPolicy } from '../budget/budget';
import { errors } from '../error';
import { enqueue, type OutboxMessage, type OutboxSent } from './outbox';

/** The outbox subscriber that closes a finding in its scanner on a person's word, through the feeder of the mount it came from. */
export const silenceSubscriber = 'silence';

/** The most stable keys of findings one close keeps a decision for. */
const findingLimit = 100;

/** A finding owed to its scanner, as its outbox row keeps it: the mount, the finding, the person's words, why and when they decided, and the stable keys of the findings the item holds, when it names them. */
const Owed = z.strictObject({
  mount: z.string().min(1).max(200),
  upstreamId,
  note: z.string().trim().min(1).max(2000),
  reason: silenceReason,
  decidedAt: z.iso.datetime(),
  findings: z.array(z.string().min(1).max(500)).max(findingLimit).optional(),
});

/**
 * Owes closing one finding in its scanner in the transaction of the answer that asked for it; a repeat of the same dedupe key is kept once, and the outbox retries the send as it does a notice.
 * @param open The caller's transaction.
 * @param owed The run that asked, its dedupe key, the mount the finding came from, the finding, and the stable keys of the findings its item holds, whose decision is kept once the close is delivered.
 * @returns Once the row is stored.
 */
export async function enqueueSilence(
  open: DatabaseTransaction,
  owed: {
    readonly runId: RunId | null;
    readonly dedupeKey: string;
    readonly mount: string;
    readonly silence: Silence;
    readonly findings?: readonly string[];
  },
): Promise<void> {
  const findings = [...new Set(owed.findings ?? [])].slice(0, findingLimit);
  await enqueue(open, {
    subscriber: silenceSubscriber,
    runId: owed.runId,
    dedupeKey: owed.dedupeKey,
    payload: { mount: owed.mount, ...owed.silence, ...(findings.length === 0 ? {} : { findings }) },
    maxAttempts: deliveryRetryPolicy.attempts,
  });
}

/**
 * Closes one owed finding in its scanner through the feeder of its mount, once a try; the feeder reads the finding first, so a retry after a lost answer changes nothing.
 * @param feeders The feeders by mount id.
 * @param message The claimed outbox message.
 * @param signal Cancels the call.
 * @returns Nothing once closed; error_silence_invalid for a row of the wrong shape, for good; error_silence_unsupported for a mount whose feeder on this worker cannot close findings, tried again, as a worker with a newer release or settings may close it; or what the feeder refused.
 */
export async function deliverSilence(
  feeders: ReadonlyMap<string, Feeder>,
  message: OutboxMessage,
  signal: AbortSignal,
): Promise<Result<OutboxSent, CallFailure>> {
  const owed = Owed.safeParse(message.payload);
  if (!owed.success)
    return err(never(problem(errors, 'error_silence_invalid', { row: message.id })));
  const { mount, upstreamId: id, note, reason, decidedAt } = owed.data;
  const close = feeders.get(mount)?.silence;
  if (close === undefined) {
    const found = problem(errors, 'error_silence_unsupported', { mount });
    return err({ ...found, retry: 'temporary', progress: 'not_sent' });
  }
  return close({ upstreamId: id, note, reason, decidedAt }, signal);
}

/**
 * Keeps, once a close is delivered, the person's decision about each finding its item holds, by mount and stable key, so a newer record of the same findings is closed again with the same words; an older decision never replaces a newer one.
 * @param database The worker's database.
 * @param message The delivered outbox message.
 * @returns Nothing once kept; error_silence_invalid for a row of the wrong shape, for good, or error_silence_unrecorded, temporary, when the database failed, so the outbox closes it again, which changes nothing in the scanner, and keeps it then.
 */
export async function keepDecision(
  database: Database,
  message: OutboxMessage,
): Promise<Result<void, CallFailure>> {
  const owed = Owed.safeParse(message.payload);
  if (!owed.success)
    return err(never(problem(errors, 'error_silence_invalid', { row: message.id })));
  const { mount, note, reason, decidedAt, findings = [] } = owed.data;
  if (findings.length === 0) return ok(undefined);
  const rows = [...new Set(findings)].map((finding) => ({
    extension: mount,
    finding,
    note,
    reason,
    decided_at: new Date(decidedAt),
    run_id: message.runId,
  }));
  const kept = await transaction(database, async (open) => {
    await open
      .insertInto('decisions')
      .values(rows)
      .onConflict((conflict) =>
        conflict
          .columns(['extension', 'finding'])
          .doUpdateSet((update) => ({
            note: update.ref('excluded.note'),
            reason: update.ref('excluded.reason'),
            decided_at: update.ref('excluded.decided_at'),
            run_id: update.ref('excluded.run_id'),
            updated_at: sql<Date>`now()`,
          }))
          .where('decisions.decided_at', '<=', (where) => where.ref('excluded.decided_at')),
      )
      .execute();
    return ok(undefined);
  });
  if (kept.ok) return kept;
  const found = problem(errors, 'error_silence_unrecorded', { mount });
  return err({ ...found, retry: 'temporary', progress: 'not_sent' });
}

/**
 * A permanent failure of a finding nothing can be closed for.
 * @param found Why, as an engine problem.
 * @returns The call failure.
 */
function never(found: ReturnType<typeof problem>): CallFailure {
  return { ...found, retry: 'permanent', progress: 'not_sent' };
}
