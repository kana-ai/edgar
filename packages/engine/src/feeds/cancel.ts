import { runId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { cancelRun } from '../store/cancel';
import { cardClosedSignal, sendSignal } from '../store/signals';
import { startedBy } from './family';
import type { PageRoutes, PolledFeed, PollOptions, StoredItem } from './types';

/** What the journal keeps as the reason a card's run was cancelled when the card closed upstream. */
const closedReason = 'The card was closed upstream.';

/**
 * Selects the unfinished runs of a card, in every project that reads the polled mount: the runs the card started and the retries of a run of the card.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param item The item.
 * @param page Each project's feed on the mount.
 * @returns The query, for a caller to narrow.
 */
function runsOfCard(
  open: DatabaseTransaction,
  feed: PolledFeed,
  item: StoredItem,
  page: PageRoutes,
) {
  const projects = [feed.project_id, ...[...page.feeds.values()].map((each) => each.project_id)];
  return open
    .selectFrom('runs')
    .select('id')
    .where('project_id', 'in', projects)
    .where('ticket', '=', item.upstreamId)
    .where((where) =>
      where.or([
        startedBy('trigger_key', `${feed.extension}:${item.upstreamId}`),
        where('retry_of', 'is not', null),
      ]),
    )
    .where('status', 'not in', ['succeeded', 'failed', 'cancelled']);
}

/** A run that opened a pull request, by its step output. */
const openedPull = sql<boolean>`exists (select 1 from steps p where p.run_id = runs.id and p.output->'pull'->>'url' is not null)`;

/**
 * Cancels the unfinished runs of a card closed upstream. A run that opened a pull request is left alone, since its own merge may be what closed the card, and its merge and deploy waits end it; it keeps the card.closed signal instead, which wakes no wait, so the pull watch tells the pull request once while it stays open.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param item The closed item.
 * @param options The release that writes.
 * @param page Each project's feed on the mount.
 * @returns Once every such run is cancelled, or asked to stop when it is running, and every one left alone holds the signal.
 */
export async function cancelClosed(
  open: DatabaseTransaction,
  feed: PolledFeed,
  item: StoredItem,
  options: PollOptions,
  page: PageRoutes,
): Promise<void> {
  const runs = await runsOfCard(open, feed, item, page)
    .where(sql<boolean>`not ${openedPull}`)
    .orderBy('id')
    .execute();
  const by = { kind: 'feeder', id: feed.name } as const;
  for (const run of runs) {
    const cancelled = await cancelRun(open, runId.parse(run.id), by, options.release, closedReason);
    if (!cancelled.ok) throw new Error(`run ${run.id} of a closed card could not be cancelled`);
  }
  const waiting = await runsOfCard(open, feed, item, page)
    .where(openedPull)
    .orderBy('id')
    .execute();
  for (const run of waiting) {
    const kept = await sendSignal(open, {
      runId: runId.parse(run.id),
      name: cardClosedSignal,
      dedupeKey: item.version,
      payload: {},
      sender: by,
      release: options.release,
    });
    if (!kept.ok) throw new Error(`run ${run.id} of a closed card could not keep its signal`);
  }
}
