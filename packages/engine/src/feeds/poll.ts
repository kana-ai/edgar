import {
  err,
  inBackground,
  ok,
  type CallFailure,
  type Feeder,
  type FeedItem,
  type FeedPosition,
  type PollPage,
  type Result,
  type UpstreamId,
} from '@edgar/core';
import { parseRow, transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { noAnswer } from '../delivery/drain';
import type { CardName } from '../delivery/public';
import type { RouteNote } from './routes';
import { endTakenRuns, watchedCards } from './taken';
import { fileOpenRuns } from './start';
import { sightingsOf, type Sighting } from './recurrence';
import { claimFeed, failed, leaseSeconds } from './claim';
import { cleanedOf, misfitOf, wakes } from './items';
import { readNaming, type CardReader, type Naming } from './mirror';
import { heldBack, holdersOf, ownedOf, type CommitVerdict } from './commits';
import { commitPage } from './store';
import {
  type ClaimedFeed,
  claimedFeed,
  type MountedFeeder,
  type PolledFeed,
  type PollOptions,
  type PollTally,
  type UntoldNote,
} from './types';

/**
 * Reads one page under the tick's timeout; a feeder that ignores the signal still ends the wait.
 * @param feeder The feeder.
 * @param position Where to resume.
 * @param options The timeout and the stop signal.
 * @param watched The cards of the mount's unended runs, which the feeder reads whatever its filters say.
 * @returns The page, or the failure.
 */
async function fetchPage(
  feeder: Feeder,
  position: FeedPosition | null,
  options: PollOptions,
  watched: readonly UpstreamId[],
): Promise<Result<PollPage, CallFailure>> {
  const signal = inBackground(options.signal, AbortSignal.timeout(options.timeoutSeconds * 1000));
  const stopped = new Promise<Result<PollPage, CallFailure>>((resolve) => {
    signal.addEventListener('abort', () => resolve(err(noAnswer)), { once: true });
  });
  return Promise.race([feeder.poll(position, signal, watched), stopped]);
}

/**
 * Decides the sightings of fixed cards among a page's items that would wake a run, under the tick's timeout; none without fix checks.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param page The page.
 * @param options The fix checks, the routing, the timeout and the stop signal.
 * @returns The sightings, undefined when the page must wait for its questions, or the database failure.
 */
async function sightingsFor(
  database: Database,
  feed: PolledFeed,
  page: PollPage,
  options: PollOptions,
): Promise<Result<ReadonlyMap<string, Sighting> | undefined, DatabaseFailure>> {
  if (options.fixes === undefined) return ok(new Map());
  const waking = page.items.filter((item) => misfitOf(item) === undefined && wakes(feed, item));
  const shared = options.routes?.has(feed.extension) === true;
  const signal = inBackground(options.signal, AbortSignal.timeout(options.timeoutSeconds * 1000));
  return sightingsOf(
    database,
    { extension: feed.extension, project: shared ? undefined : feed.project_id },
    waking,
    { checks: options.fixes, signal },
  );
}

/**
 * Asks which project holds the commit of each item of a shared mount that no project ran yet and no label routes, under the tick's timeout.
 * @param database The typed database.
 * @param feed The polled feed.
 * @param page The page.
 * @param options The routing, the forges, the timeout and the stop signal.
 * @returns The verdict by item upstream id, or the database failure.
 */
async function holdersFor(
  database: Database,
  feed: PolledFeed,
  page: PollPage,
  options: PollOptions,
): Promise<Result<ReadonlyMap<string, CommitVerdict>, DatabaseFailure>> {
  const routing = options.routes?.get(feed.extension);
  if (routing === undefined || options.commits === undefined) return ok(new Map());
  const owned = await ownedOf(database, feed.extension, page, routing);
  if (!owned.ok) return owned;
  const signal = inBackground(options.signal, AbortSignal.timeout(options.timeoutSeconds * 1000));
  return ok(await holdersOf(feed, page, routing, options.commits, { owned: owned.value, signal }));
}

/**
 * Describes a mount held back for a forge's answer, for the log.
 * @param extension The held mount.
 * @param options The tick's options, whose commit checks know when the mount was first held.
 * @returns The mount, when it was first held, and why.
 */
function heldOf(extension: string, options: PollOptions): NonNullable<PollTally['held']> {
  const since = options.commits?.held.get(extension) ?? Date.now();
  const reason = 'a forge mount is paused, so the commits of its items cannot be looked up';
  return { mount: extension, since: new Date(since).toISOString(), reason };
}

/**
 * Builds the tick's reader of the cards items name on the tracker a feed names, when it names a tracker of another mount and the tick can read names: its card keys read now, before any transaction, and each card asked of the tracker once a tick, under the tick's timeout, so a card that could not be read waits for the next tick.
 * @param feed The claimed feed.
 * @param options The card names reader, the timeout and the stop signal.
 * @returns The reader, or undefined when the tick reads no names.
 */
async function cardReader(
  feed: ClaimedFeed,
  options: PollOptions,
): Promise<CardReader | undefined> {
  const { tracker } = feed.settings;
  const names = options.cardNames;
  if (names === undefined || tracker === 'none' || tracker === feed.extension) return undefined;
  const timed = () =>
    inBackground(options.signal, AbortSignal.timeout(options.timeoutSeconds * 1000));
  const keys = await names.keys(tracker, timed());
  const cards = new Map<string, Promise<CardName>>();
  const card = (key: string) => {
    const known = cards.get(key) ?? names.card(tracker, key, timed());
    cards.set(key, known);
    return known;
  };
  return { tracker, keys, card };
}

/**
 * Reads, before a page's transaction, the cards its items that answer requests name on the feed's tracker, from their text as it is stored.
 * @param items The page's items.
 * @param reader The tick's reader, if it has one.
 * @returns What the items name, undefined when the tick reads no names.
 */
async function pageNaming(
  items: readonly FeedItem[],
  reader: CardReader | undefined,
): Promise<Naming | undefined> {
  if (reader === undefined) return undefined;
  const requests = items.filter((item) => item.request !== undefined).map(cleanedOf);
  return readNaming(requests, reader);
}

/**
 * Finds the feeder a claimed feed reads.
 * @param feed The claimed feed.
 * @param options The tick's feeders.
 * @returns The feeder and its kind; a feed claimed for a feeder this release does not serve is a broken invariant.
 */
function mountedOf(feed: ClaimedFeed, options: PollOptions): MountedFeeder {
  const mounted = options.feeders.get(feed.extension);
  if (mounted === undefined)
    throw new Error(`feed ${feed.name} was claimed for a feeder this release does not serve`);
  return mounted;
}

/**
 * Reads pages from the claimed feed and commits each, until it is caught up, its cursor repeats, another poller wins, a call fails, or the page bound is reached.
 * @param database The typed database.
 * @param feed The claimed feed.
 * @param options The tick's options.
 * @param reader The tick's reader of the cards items name on the feed's tracker, if it has one.
 * @returns The tally, or the database failure.
 */
async function pages(
  database: Database,
  feed: ClaimedFeed,
  options: PollOptions,
  reader: CardReader | undefined,
): Promise<Result<PollTally, DatabaseFailure>> {
  const mounted = mountedOf(feed, options);
  const tally = { feed: feed.name, pages: 0, stored: 0, started: 0 };
  const notes: RouteNote[] = [];
  const untold: UntoldNote[] = [];
  const renewed: string[] = [];
  const summary = () => ({
    ...tally,
    ...(notes.length === 0 ? {} : { routing: notes }),
    ...(untold.length === 0 ? {} : { untold }),
    ...(renewed.length === 0 ? {} : { renewed }),
  });
  const watched = await watchedCards(database, feed.extension);
  if (!watched.ok) return watched;
  let current: PolledFeed = { ...feed, kind: mounted.kind };
  while (tally.pages < options.maxPages && !options.signal.aborted) {
    const page = await fetchPage(mounted.feeder, current.position, options, watched.value);
    if (!page.ok) return failed(database, current, page.error, summary());
    const sightings = await sightingsFor(database, current, page.value, options);
    if (!sightings.ok) return failed(database, current, sightings.error, summary());
    if (sightings.value === undefined) return ok({ ...summary(), outcome: 'more' });
    const holders = await holdersFor(database, current, page.value, options);
    if (!holders.ok) return failed(database, current, holders.error, summary());
    if (heldBack(current.extension, page.value, holders.value, options.commits))
      return ok({ ...summary(), outcome: 'more', held: heldOf(current.extension, options) });
    const naming = await pageNaming(page.value.items, reader);
    const decided = { sightings: sightings.value, holders: holders.value, naming };
    const more = !page.value.complete && page.value.next !== current.position;
    const last = tally.pages + 1 >= options.maxPages;
    const due = !more ? current.poll_seconds : last ? 0 : leaseSeconds(options);
    const committed = await transaction(database, (open) =>
      commitPage(open, current, page.value, due, options, decided),
    );
    if (!committed.ok) return failed(database, current, committed.error, summary());
    if (committed.value === undefined) return ok({ ...summary(), outcome: 'lost' });
    tally.pages += 1;
    tally.stored += committed.value.stored;
    tally.started += committed.value.started;
    notes.push(...committed.value.notes);
    untold.push(...committed.value.untold);
    renewed.push(...committed.value.renewed);
    current = { ...current, position: page.value.next, version: current.version + 1, failures: 0 };
    if (!more) return ok({ ...summary(), outcome: 'caught_up' });
  }
  return ok({ ...summary(), outcome: 'more' });
}

/**
 * Runs one poll tick: claims the feed due longest, reads the card keys of its tracker, and reads it page by page, with the cards each page's items name there, each page committed with its items, runs and cursor in one transaction, then files a card for each of its open runs that has none when the feed files cards, and ends the waiting runs of the cards a person took; a failure of that last check is named in the tally and fails nothing.
 * @param database The typed database.
 * @param options The feeders, workflows, trust rules, run defaults and bounds.
 * @returns What the tick did, undefined when no feed was due, or the database failure.
 */
export async function pollFeed(
  database: Database,
  options: PollOptions,
): Promise<Result<PollTally | undefined, DatabaseFailure>> {
  const claimed = await transaction(database, async (open) => ok(await claimFeed(open, options)));
  if (!claimed.ok) return claimed;
  if (claimed.value === undefined) return ok(undefined);
  const row = claimed.value;
  const parsed = parseRow(claimedFeed, 'feeds', row.feed_id, row);
  if (!parsed.ok)
    return failed(database, row, parsed.error, { feed: row.name, pages: 0, stored: 0, started: 0 });
  const reader = await cardReader(parsed.value, options);
  const polled = await pages(database, parsed.value, options, reader);
  if (!polled.ok) return polled;
  const late = await fileOpenRuns(database, parsed.value, options.kinds, reader);
  if (!late.ok) return late;
  const feeder = options.feeders.get(row.extension)?.feeder;
  const taken = await endTakenRuns(database, parsed.value, feeder, options);
  return taken.ok ? polled : ok({ ...polled.value, takenCheck: taken.error.code });
}
