import {
  err,
  problem,
  silenceReason,
  upstreamId,
  type CallFailure,
  type Feeder,
  type Result,
  type RunId,
  type Silence,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import { deliveryRetryPolicy } from '../budget/budget';
import { errors } from '../error';
import { enqueue, type OutboxMessage, type OutboxSent } from './outbox';

/** The outbox subscriber that closes a finding in its scanner on a person's word, through the feeder of the mount it came from. */
export const silenceSubscriber = 'silence';

/** A finding owed to its scanner, as its outbox row keeps it: the mount, the finding, the person's words, why and when they decided. */
const Owed = z.strictObject({
  mount: z.string().min(1).max(200),
  upstreamId,
  note: z.string().trim().min(1).max(2000),
  reason: silenceReason,
  decidedAt: z.iso.datetime(),
});

/**
 * Owes closing one finding in its scanner in the transaction of the answer that asked for it; a repeat of the same dedupe key is kept once, and the outbox retries the send as it does a notice.
 * @param open The caller's transaction.
 * @param owed The run that asked, its dedupe key, the mount the finding came from and the finding.
 * @returns Once the row is stored.
 */
export async function enqueueSilence(
  open: DatabaseTransaction,
  owed: {
    readonly runId: RunId | null;
    readonly dedupeKey: string;
    readonly mount: string;
    readonly silence: Silence;
  },
): Promise<void> {
  await enqueue(open, {
    subscriber: silenceSubscriber,
    runId: owed.runId,
    dedupeKey: owed.dedupeKey,
    payload: { mount: owed.mount, ...owed.silence },
    maxAttempts: deliveryRetryPolicy.attempts,
  });
}

/**
 * Closes one owed finding in its scanner through the feeder of its mount, once a try; the feeder reads the finding first, so a retry after a lost answer changes nothing.
 * @param feeders The feeders by mount id.
 * @param message The claimed outbox message.
 * @param signal Cancels the call.
 * @returns Nothing once closed; error_silence_invalid for a row of the wrong shape, error_silence_unsupported for a mount whose feeder cannot close findings, both for good, or what the feeder refused.
 */
export async function deliverSilence(
  feeders: ReadonlyMap<string, Feeder>,
  message: OutboxMessage,
  signal: AbortSignal,
): Promise<Result<OutboxSent, CallFailure>> {
  const owed = Owed.safeParse(message.payload);
  if (!owed.success)
    return err(never(problem(errors, 'error_silence_invalid', { row: message.id })));
  const { mount, ...silence } = owed.data;
  const close = feeders.get(mount)?.silence;
  if (close === undefined)
    return err(never(problem(errors, 'error_silence_unsupported', { mount })));
  return close(silence, signal);
}

/**
 * A permanent failure of a finding nothing can be closed for.
 * @param found Why, as an engine problem.
 * @returns The call failure.
 */
function never(found: ReturnType<typeof problem>): CallFailure {
  return { ...found, retry: 'permanent', progress: 'not_sent' };
}
