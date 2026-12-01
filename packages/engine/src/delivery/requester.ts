import { memberId, type NotifyEvent, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import type { QueuedNotice } from './notify';
import { enqueuePersonal } from './personal';

/** The part of a run's input that names its card by its short key and its link. */
const RunKey = z.object({
  item: z.object({ key: z.string().optional(), url: z.string().optional() }),
});

/** What the person who started a run hears when it ends, by the state it ended in. */
const endedText = {
  succeeded: { event: 'finished', text: 'It finished. Its page shows what it did.' },
  failed: {
    event: 'failed',
    text: 'It stopped without finishing. Its page says where, and it can be retried from there.',
  },
  cancelled: { event: 'failed', text: 'It was cancelled.' },
} as const satisfies Record<
  'succeeded' | 'failed' | 'cancelled',
  { readonly event: NotifyEvent; readonly text: string }
>;

/**
 * Queues a notice for the person who started a run, on the channels they chose for its event, in the transaction of the fact behind it; a run nobody started, such as one a feeder found, tells nobody, and neither does a change the person made themselves.
 * @param open The caller's transaction.
 * @param run The run.
 * @param told The event, the notice, its dedupe key, and the member who made the change, when a member did.
 * @returns Once the notice is queued or skipped.
 */
export async function tellRequester(
  open: DatabaseTransaction,
  run: RunId,
  told: {
    readonly event: NotifyEvent;
    readonly notice: QueuedNotice;
    readonly dedupeKey: string;
    readonly by?: string | undefined;
  },
): Promise<void> {
  const row = await open
    .selectFrom('runs')
    .select('requested_by')
    .where('id', '=', run)
    .executeTakeFirst();
  const requester = row?.requested_by ?? null;
  if (requester === null || requester === told.by) return;
  await enqueuePersonal(open, {
    runId: run,
    event: told.event,
    dedupeKey: told.dedupeKey,
    notice: told.notice,
    people: [memberId.parse(requester)],
  });
}

/**
 * Names the member who cancelled a run, from its journal; none when the engine or a feeder did.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns The member's id, or undefined.
 */
async function cancellerOf(open: DatabaseTransaction, run: RunId): Promise<string | undefined> {
  const row = await open
    .selectFrom('step_events')
    .select(['actor_kind', 'actor_id'])
    .where('run_id', '=', run)
    .where('type', 'in', ['run_cancel_requested', 'run_cancelled'])
    .orderBy('n', 'desc')
    .executeTakeFirst();
  return row?.actor_kind === 'member' ? row.actor_id : undefined;
}

/**
 * Tells the person who started a run, once, that it finished, failed or was cancelled, naming its card by its key and title; a cancel they made themselves tells them nothing.
 * @param open The transaction that ends the run.
 * @param run The run.
 * @param to The state it ended in.
 * @returns Once the notice is queued or skipped.
 */
export async function tellRequesterEnded(
  open: DatabaseTransaction,
  run: RunId,
  to: keyof typeof endedText,
): Promise<void> {
  const row = await open
    .selectFrom('runs')
    .select(['title', 'input'])
    .where('id', '=', run)
    .executeTakeFirst();
  const key = RunKey.safeParse(row?.input);
  const card = {
    id: key.success ? key.data.item.key : undefined,
    url: key.success ? key.data.item.url : undefined,
    title: row?.title.trim() ?? '',
    source: undefined,
  };
  const { event, text } = endedText[to];
  await tellRequester(open, run, {
    event,
    notice: { kind: 'ended', card, text, link: 'Open run' },
    dedupeKey: `${run}:requester-ended`,
    by: to === 'cancelled' ? await cancellerOf(open, run) : undefined,
  });
}
