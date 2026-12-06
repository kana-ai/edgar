import {
  inBackground,
  ok,
  runId,
  upstreamId,
  type Feeder,
  type NoticePerson,
  type ProviderError,
  type Result,
  type RunId,
  type UpstreamId,
} from '@edgar/core';
import { read, transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { followThread } from '../delivery/notify';
import { stopKey } from '../delivery/turn';
import { cancelRun } from '../store/cancel';
import { sql, type RawBuilder } from 'kysely';
import type { RunStatus } from '../machine/run';
import { ofCards } from './family';
import { fedBy, handOverOf } from './moves';

/** What the journal keeps as the reason a run was cancelled when a person took its card. */
const takenReason = 'A person took the card.';

/**
 * The most waiting runs one tick asks about.
 * shortcut: the oldest 200 runs only, page through them when a mount has more runs waiting on people at once.
 */
const waitingLimit = 200;

/** The feed whose mount is checked: its mount and its name, which cancels as the feeder. */
interface CheckedFeed {
  readonly extension: string;
  readonly name: string;
}

/**
 * Reads the unfinished runs that wait on a person for a card of the mount, in every project with a feed on it and every project a card was moved to under one of those feeds: the runs the card started and the retries of a run of the card, never a retry of a ticket the mount did not start, which its feeder would not know.
 * @param database The typed database.
 * @param feed The polled feed.
 * @returns Each run with its card, or the database failure.
 */
async function waitingRuns(
  database: Database,
  feed: CheckedFeed,
): Promise<
  Result<readonly { readonly id: string; readonly ticket: string | null }[], DatabaseFailure>
> {
  return read(database, (open) =>
    open
      .selectFrom('runs')
      .select(['id', 'ticket'])
      .where('status', '=', 'waiting')
      .where('waiting_on', '=', 'person')
      .where('ticket', 'is not', null)
      .where(fedBy('runs', mountProjects(feed.extension)))
      .where(ofCards(feed.extension))
      .orderBy('id')
      .limit(waitingLimit)
      .execute(),
  );
}

/**
 * Lists, in SQL, the projects with a live feed on a mount.
 * @param extension The mount.
 * @returns The query.
 */
function mountProjects(extension: string): RawBuilder<string> {
  return sql<string>`SELECT project_id FROM feeds WHERE extension = ${extension} AND archived_at IS NULL`;
}

/** The run statuses that end a run, whose card no longer needs watching. */
const endedStatuses: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];

/**
 * The most cards one poll reads by id besides the feed's filters.
 * shortcut: past 200 unended runs on one mount, the cards of the oldest runs are not read by id; page the ids if a mount ever holds more at once. The newest runs come first, an order a run's progress never changes, so the set, and the cursor keyed by it, stays put between polls.
 */
const watchedLimit = 200;

/**
 * Reads the cards of the mount that unended EDGAR runs work on or wait on: the cards the mount's runs and their retries were started by, in every project with a feed on it and every project a card was moved to under one of those feeds, and the cards runs filed on it as a tracker; each poll reads them by id, so a card handed to a person, or filed without the feed's label, stays heard while its run lives.
 * @param database The typed database.
 * @param extension The polled feed's mount.
 * @returns The cards' ids, or the database failure.
 */
export async function watchedCards(
  database: Database,
  extension: string,
): Promise<Result<readonly UpstreamId[], DatabaseFailure>> {
  const started = sql<boolean>`(${ofCards(extension)} AND ${fedBy('runs', mountProjects(extension))})`;
  const filed = sql<boolean>`(runs.settings->>'tracker' = ${extension} AND runs.settings->>'card' IS NOT NULL)`;
  const card = sql<string>`CASE WHEN ${started} THEN runs.ticket ELSE runs.settings->>'card' END`;
  const rows = await read(database, (open) =>
    open
      .selectFrom('runs')
      .select(card.as('card'))
      .where('status', 'not in', endedStatuses)
      .where(sql<boolean>`(${started} OR ${filed})`)
      .groupBy(sql`1`)
      .orderBy(sql`max(runs.created_at)`, 'desc')
      .orderBy(sql`1`)
      .limit(watchedLimit)
      .execute(),
  );
  if (!rows.ok) return rows;
  return ok(rows.value.flatMap((row) => (row.card === null ? [] : [upstreamId.parse(row.card)])));
}

/**
 * Tells each thread that a person took its card and cancels its run, in one transaction; the taken update is keyed as the run's ending, so the cancel adds no second line that it was cancelled; a run that stopped waiting on a person since it was read is left alone.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param taken Each run and the person who took its card.
 * @param release The release that writes.
 * @returns Nothing, or the database failure.
 */
async function endTaken(
  database: Database,
  feed: CheckedFeed,
  taken: readonly { readonly run: RunId; readonly by: NoticePerson }[],
  release: string,
): Promise<Result<void, DatabaseFailure>> {
  const by = { kind: 'feeder', id: feed.name } as const;
  return transaction(database, async (open) => {
    for (const each of taken) {
      const waiting = await open
        .selectFrom('runs')
        .select('id')
        .where('id', '=', each.run)
        .where('waiting_on', '=', 'person')
        .forUpdate()
        .executeTakeFirst();
      if (waiting === undefined) continue;
      const key = await stopKey(open, each.run, 'ended');
      await followThread(open, each.run, key, { kind: 'taken', by: each.by });
      const cancelled = await cancelRun(open, each.run, by, release, { reason: takenReason });
      if (!cancelled.ok) throw new Error(`run ${each.run} of a taken card could not be cancelled`);
    }
    return ok(undefined);
  });
}

/**
 * Reads the members Edgar itself handed cards of the mount to, each by the run that handed it over, from the card's owed status, which carries the hand-over in the same write, keyed by that run and the card, so a hand-over an earlier run left never counts for a later one.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param tickets The cards.
 * @returns Each handed card's member email, lowercased, by `run:card`, or the database failure.
 */
async function handedCards(
  database: Database,
  feed: CheckedFeed,
  tickets: readonly UpstreamId[],
): Promise<Result<ReadonlyMap<string, string>, DatabaseFailure>> {
  const rows = await read(database, (open) =>
    open
      .selectFrom('owed_writes')
      .select(['target', 'desired', 'run_id'])
      .where('extension', '=', feed.extension)
      .where('slot', '=', 'status')
      .where('target', 'in', tickets)
      .where('run_id', 'is not', null)
      .execute(),
  );
  if (!rows.ok) return rows;
  const handed = new Map<string, string>();
  for (const row of rows.value) {
    const assignee = handOverOf(row.desired);
    if (assignee?.kind === 'person')
      handed.set(`${row.run_id ?? ''}:${row.target}`, assignee.email.toLowerCase());
  }
  return ok(handed);
}

/**
 * Asks the feeder who has the cards whose runs wait on a person, and ends the runs of the cards a person took; a card still with Edgar, with nobody, with the member that same waiting run handed it to, or not found is left alone, and a feeder that cannot tell is not asked.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param feeder The feed's feeder.
 * @param options The release that writes, the timeout and the stop signal.
 * @returns Nothing, or the failure of the feeder's call or of the database.
 */
export async function endTakenRuns(
  database: Database,
  feed: CheckedFeed,
  feeder: Feeder | undefined,
  options: {
    readonly release: string;
    readonly timeoutSeconds: number;
    readonly signal: AbortSignal;
  },
): Promise<Result<void, ProviderError | DatabaseFailure>> {
  if (feeder?.assignees === undefined) return ok(undefined);
  const waiting = await waitingRuns(database, feed);
  if (!waiting.ok) return waiting;
  const runs = waiting.value.flatMap((run) =>
    run.ticket === null ? [] : [{ run: runId.parse(run.id), ticket: upstreamId.parse(run.ticket) }],
  );
  if (runs.length === 0) return ok(undefined);
  const signal = inBackground(options.signal, AbortSignal.timeout(options.timeoutSeconds * 1000));
  const tickets = [...new Set(runs.map((each) => each.ticket))];
  const assigned = await feeder.assignees(tickets, signal);
  if (!assigned.ok) return assigned;
  const handed = await handedCards(database, feed, tickets);
  if (!handed.ok) return handed;
  const taken = runs.flatMap((each) => {
    const assignee = assigned.value.get(each.ticket);
    if (assignee?.kind !== 'person') return [];
    const to = handed.value.get(`${each.run}:${each.ticket}`);
    const ours = to !== undefined && to === assignee.person.email?.toLowerCase();
    return ours ? [] : [{ run: each.run, by: assignee.person }];
  });
  return taken.length === 0 ? ok(undefined) : endTaken(database, feed, taken, options.release);
}
