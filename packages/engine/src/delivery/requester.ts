import { sql } from 'kysely';
import { memberId, type Notice, type NotifyEvent, type RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import { enqueueNotice, type QueuedNotice } from './notify';
import { personalRoute, routeOf } from './people';
import { enqueuePersonal } from './personal';
import { stopKey, thisTurn } from './turn';

/** The part of a run's input that names its card by its short key and its link. */
const RunKey = z.object({
  item: z.object({ key: z.string().optional(), url: z.string().optional() }),
});

/** What the person who started a run hears when it ends, by the state it ended in; `unfinished` is a run that succeeded with its work left undone, told under the event of a finished run, so it reaches the same channels as the plain ending it replaces. */
const endedText = {
  succeeded: {
    event: 'finished',
    outcome: 'finished',
    text: 'It finished. Its page shows what it did.',
  },
  unfinished: {
    event: 'finished',
    outcome: 'stopped',
    text: 'It stopped before its work was done. Its page says why.',
  },
  failed: {
    event: 'failed',
    outcome: 'stopped',
    text: 'It stopped without finishing. Its page says where, and it can be retried from there.',
  },
  cancelled: { event: 'failed', outcome: 'cancelled', text: 'It was cancelled.' },
} as const satisfies Record<
  'succeeded' | 'unfinished' | 'failed' | 'cancelled',
  {
    readonly event: NotifyEvent;
    readonly outcome: Extract<Notice, { readonly kind: 'ended' }>['outcome'];
    readonly text: string;
  }
>;

/**
 * Queues a run's notice for whoever it is for, in the transaction of the fact behind it: an announcement goes where the notifier posts; a reply to one person's own request, such as a review done, goes only to the person who asked for the run, on the one channel their choices and linked chat account allow, and one that reaches nobody is kept as a notifier row that delivery skips, so the outbox shows it went nowhere.
 * @param open The caller's transaction.
 * @param queued The run, its dedupe key and the notice.
 * @returns Once the notice is queued.
 */
export async function enqueueRunNotice(
  open: DatabaseTransaction,
  queued: { readonly runId: RunId; readonly dedupeKey: string; readonly notice: QueuedNotice },
): Promise<void> {
  const route = routeOf(queued.notice.kind);
  const to =
    route.to === 'person' ? await personalRoute(open, queued.runId, route.event) : undefined;
  if (route.to === 'workspace' || to === undefined) return enqueueNotice(open, queued);
  await enqueuePersonal(open, {
    ...queued,
    event: route.event,
    people: [to.member],
    channel: to.channel,
  });
}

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
 * Tells whether a run already queued a review done in its current turn, the reply that tells its person the change they asked for is made, so its plain finish would only repeat it; one from before a person sent the run back does not count.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns Whether it did.
 */
async function toldDone(open: DatabaseTransaction, run: RunId): Promise<boolean> {
  const row = await open
    .selectFrom('outbox')
    .select('id')
    .where('run_id', '=', run)
    .where(sql<boolean>`payload->>'kind' = 'review_done'`)
    .where(thisTurn(run))
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Tells the person who started a run, once and once more after each time it was sent back, that it finished, left its work unfinished, failed or was cancelled, except a finish a review done already told them, naming its card by its key and title, and why when the caller knows; a cancel they made themselves tells them nothing.
 * @param open The transaction that ends the run, or that of the step that left its work unfinished.
 * @param run The run.
 * @param to How it ended.
 * @param why What they hear in place of the plain ending, such as the cause a failed run stopped on, and the member who cancelled it.
 * @returns Once the notice is queued or skipped.
 */
export async function tellRequesterEnded(
  open: DatabaseTransaction,
  run: RunId,
  to: keyof typeof endedText,
  why?: { readonly text: string; readonly by?: string | undefined },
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
  if (to === 'succeeded' && (await toldDone(open, run))) return;
  const { event, outcome, text } = endedText[to];
  await tellRequester(open, run, {
    event,
    notice: { kind: 'ended', outcome, card, text: why?.text ?? text, link: 'Open run' },
    dedupeKey: await stopKey(open, run, 'requester-ended'),
    by: why?.by,
  });
}
