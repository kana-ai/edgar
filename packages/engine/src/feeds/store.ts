import {
  ok,
  projectId,
  runId,
  silenceReason,
  type FeedComment,
  type FeedItem,
  type PollPage,
  type Result,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { enqueueSilence } from '../delivery/silence';
import { storeComments, storeEdits } from './comments';
import type { CommitVerdict } from './commits';
import { feedProject } from './moves';
import { feedsOf, ownerOf, routeOf, type Route, type RouteNote } from './routes';
import { sightingKey, tell, type Sighting } from './recurrence';
import { intake, rulesOf, trustOf } from './trust';
import { cancelClosed } from './cancel';
import { stampedFailure } from './claim';
import { waits } from './family';
import { keepCard } from './filed';
import { cleanedOf, closes, filedOf, insertItem, misfitOf, skippedFacts, wakes } from './items';
import type { Names } from './mirror';
import { runFor } from './start';
import type {
  PageRoutes,
  PageTally,
  PolledFeed,
  PollOptions,
  StoredItem,
  Target,
  UntoldNote,
} from './types';

/** What a page's items are decided with before its transaction: the sightings of fixed cards, what the forges said about each item's commit, and the cards its items name, by tracker. */
export interface Decided {
  readonly sightings: ReadonlyMap<string, Sighting>;
  readonly holders: ReadonlyMap<string, CommitVerdict>;
  readonly names: Names | undefined;
}

/**
 * The note an item's route is worth: one that routed nowhere or by a label conflict, and one that named a commit yet routed by a rule after the commit, with what the forges said.
 * @param route The route, undefined when the project that ran the card keeps it.
 * @param item The item.
 * @param verdict What the forges said about its commit, if they were asked.
 * @returns The note, or undefined.
 */
function noteOf(
  route: Route | undefined,
  item: StoredItem,
  verdict: CommitVerdict | undefined,
): RouteNote | undefined {
  if (route === undefined) return undefined;
  const fellBack = item.commit !== undefined && route.rule !== 'label' && route.rule !== 'commit';
  const commit = verdict === undefined || verdict.kind === 'one' ? 'unasked' : verdict.kind;
  if (fellBack) return { ...route, item: item.upstreamId, commit };
  if (route.project === undefined || route.conflict === true)
    return { ...route, item: item.upstreamId };
  return undefined;
}

/**
 * Owes closing a newer record of findings a person closed upstream again, with the same words, when the polled mount can close findings and a delivered decision covers every finding the item holds; the newest of those decisions gives the words, and the close is decided now, so the scanner takes the newer record.
 * @param open The page's transaction.
 * @param feed The polled feed, whose mount the decisions are kept on.
 * @param item The item, its findings cleaned.
 * @param options The feeders by mount.
 * @param page The page's routes, whose renewed items it adds to.
 * @returns Whether the close was owed instead of a run.
 */
async function renewed(
  open: DatabaseTransaction,
  feed: PolledFeed,
  item: StoredItem,
  options: PollOptions,
  page: PageRoutes,
): Promise<boolean> {
  const findings = item.findings ?? [];
  if (findings.length === 0 || options.feeders.get(feed.extension)?.feeder.silence === undefined)
    return false;
  const decisions = await open
    .selectFrom('decisions')
    .select(['note', 'reason', 'run_id'])
    .where('extension', '=', feed.extension)
    .where('finding', 'in', [...findings])
    .orderBy('decided_at', 'desc')
    .execute();
  const newest = decisions[0];
  const reason = silenceReason.safeParse(newest?.reason);
  if (decisions.length < findings.length || newest === undefined || !reason.success) return false;
  await enqueueSilence(open, {
    runId: newest.run_id === null ? null : runId.parse(newest.run_id),
    dedupeKey: `renew:${feed.extension}:${item.upstreamId}:${item.version}`,
    mount: feed.extension,
    silence: {
      upstreamId: item.upstreamId,
      note: newest.note,
      reason: reason.data,
      decidedAt: new Date().toISOString(),
    },
  });
  page.renewed.push(item.upstreamId);
  return true;
}

/**
 * Finds where a later version of an item goes when its card's last run was moved to a project that reads no feed of the item's mount: that project, under the feed that still owns the card, the polled feed or another project's feed of the mount.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param item The item.
 * @param page Each project's feed on the mount.
 * @returns The owning feed, set to start its run in the project the card moved to, or undefined when its last run is no such move.
 */
async function movedOwner(
  open: DatabaseTransaction,
  feed: PolledFeed,
  item: StoredItem,
  page: PageRoutes,
): Promise<PolledFeed | undefined> {
  const last = await open
    .selectFrom('runs')
    .innerJoin('projects', 'projects.id', 'runs.project_id')
    .select(['runs.project_id', 'projects.slug', 'projects.archived_at'])
    .select(sql<string | null>`runs.settings->>'feed_project'`.as('home'))
    .select(sql<string | null>`runs.settings->>'feed'`.as('feed'))
    .where('runs.trigger_key', '=', `${feed.extension}:${item.upstreamId}`)
    .orderBy('runs.created_at', 'desc')
    .orderBy('runs.id', 'desc')
    .executeTakeFirst();
  const home = feedProject.parse(last?.home ?? undefined);
  if (last === undefined || home === undefined || last.archived_at !== null) return undefined;
  const owner = [feed, ...page.feeds.values()].find(
    (each) => each.project_id === home && each.name === last.feed,
  );
  if (owner === undefined) return undefined;
  const moved = { project_id: projectId.parse(last.project_id), slug: last.slug };
  return { ...feed, ...owner, ...moved, home: owner.project_id };
}

/**
 * Finds the feed that runs an item: the project a card was moved to that reads no feed of the mount keeps it, under the feed that owns it; else the polled feed on a mount no other project feeds from; on a shared mount, the project that already ran the card keeps it, and otherwise its route decides, with the project whose repository holds its commit. A route to nowhere, by a label conflict, or past a commit no forge tied to one project is worth logging.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param item The item, its text cleaned.
 * @param options The routing of each shared mount.
 * @param page Each project's feed on the mount, and what the forges said about each item's commit.
 * @returns The target, its feed keeping the polled feed's row, cursor and mount.
 */
async function targetOf(
  open: DatabaseTransaction,
  feed: PolledFeed,
  item: StoredItem,
  options: PollOptions,
  page: PageRoutes,
): Promise<Target> {
  const moved = await movedOwner(open, feed, item, page);
  if (moved !== undefined) return { feed: moved, note: undefined };
  const routing = options.routes?.get(feed.extension);
  if (routing === undefined) return { feed, note: undefined };
  const owner = await ownerOf(open, feed.extension, item.upstreamId, routing);
  const verdict = page.holders.get(item.upstreamId);
  const holder = verdict?.kind === 'one' ? verdict.project : undefined;
  const route = owner === undefined ? routeOf(item, routing, holder) : undefined;
  const project = owner ?? route?.project;
  const found = project === undefined ? undefined : page.feeds.get(project);
  return {
    feed: found === undefined ? undefined : { ...feed, ...found },
    note: noteOf(route, item, verdict),
  };
}

/**
 * Stores one fitting item once per version under the polled feed, and starts its run, with the trust, workflow and tracker of the project it routes to, when it wakes one there; a replayed version, Edgar's own item, a card Edgar filed that no person handed back to it, a self-wake and a version whose request waits for its card's run to end are skipped, and a run that waits on a person for an older request ends first. What a card Edgar filed says is kept on its record, never as an item, and a filed card no person handed back joins the page's edits, which may pick it back up once the page's comments are read.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param raw The item as the feeder read it.
 * @param options The tick's options.
 * @param page Each project's feed on the mount, where an item that routed nowhere or by a label conflict is noted, the page's sightings of fixed cards, the cards its items name, by tracker, and the filed cards it read.
 * @returns skipped, stored (no run, routed nowhere, a sighting the fixed card is told of, or an existing run took the new version), or started.
 */
async function storeItem(
  open: DatabaseTransaction,
  feed: PolledFeed,
  raw: FeedItem,
  options: PollOptions,
  page: PageRoutes,
): Promise<'skipped' | 'stored' | 'started'> {
  const filed = await filedOf(open, raw.upstreamId);
  const trust = intake(raw, rulesOf(feed, options), filed);
  const item = cleanedOf(raw);
  if (filed !== undefined) await keepCard(open, item);
  if (filed !== undefined && trust === 'dropped') page.edits.push(item);
  if (trust === 'dropped') return 'skipped';
  const shared = options.routes?.has(feed.extension) === true;
  const place = { extension: feed.extension, projectId: shared ? undefined : feed.project_id };
  const canceller = { name: feed.name, release: options.release };
  if (await waits(open, { ...place, ...canceller }, item)) return 'skipped';
  const inserted = await insertItem(open, feed, item, trust);
  if (inserted === undefined) return 'skipped';
  if (closes(feed, item)) await cancelClosed(open, feed, item, options, page);
  if (!wakes(feed, item)) return 'stored';
  if (await renewed(open, feed, item, options, page)) return 'stored';
  const target = await targetOf(open, feed, item, options, page);
  if (target.note !== undefined) page.notes.push(target.note);
  if (target.feed === undefined || !wakes(target.feed, item)) return 'stored';
  const sighting = page.sightings.get(sightingKey(item));
  if (sighting?.kind === 'told') {
    if (sighting.earlier.card === undefined)
      page.untold.push({
        item: item.upstreamId,
        run: sighting.earlier.id,
        reason: sighting.reason,
      });
    else await tell(open, sighting);
    return 'stored';
  }
  const owned = trustOf(raw, rulesOf(target.feed, options));
  const feeds = { polled: feed, runs: target.feed, recurrence: sighting, names: page.names };
  return runFor(open, feeds, item, owned, options, inserted.id);
}

/**
 * Stores a page's fitting items, then its comments, then picks back up the filed cards a person edited, starting the runs they wake; a mention that a card's item carries into the run it started in this page starts no answer run, since that run reads it.
 * @param open The page's transaction.
 * @param feed The claimed feed.
 * @param items The items that fit their columns.
 * @param comments The page's comments.
 * @param options The tick's options.
 * @param decided The page's sightings of fixed cards, and the project whose repository holds each item's commit.
 * @returns How many items and comments were stored and runs started, and the routes worth logging.
 */
async function storeAll(
  open: DatabaseTransaction,
  feed: PolledFeed,
  items: readonly FeedItem[],
  comments: readonly FeedComment[],
  options: PollOptions,
  decided: Decided,
): Promise<PageTally> {
  const notes: RouteNote[] = [];
  const untold: UntoldNote[] = [];
  const renewed: string[] = [];
  const edits: StoredItem[] = [];
  const tally = { stored: 0, started: 0, notes, untold, renewed };
  const routing = options.routes?.get(feed.extension);
  const names = options.workflows.map((workflow) => workflow.name);
  const feeds = await feedsOf(open, feed, routing, names);
  const page = { feeds, notes, ...decided, untold, renewed, edits };
  const outcomes = [];
  const woken = new Map<string, readonly string[]>();
  for (const item of items) {
    const outcome = await storeItem(open, feed, item, options, page);
    if (outcome === 'started') woken.set(item.upstreamId, item.comments ?? []);
    outcomes.push(outcome);
  }
  outcomes.push(...(await storeComments(open, feed, comments, options, page.feeds, woken)));
  outcomes.push(...(await storeEdits(open, feed, edits, options, page.feeds)));
  for (const outcome of outcomes) {
    tally.stored += outcome === 'skipped' ? 0 : 1;
    tally.started += outcome === 'started' ? 1 : 0;
  }
  return tally;
}

/**
 * Commits one page in one transaction: moves the cursor first under compare-and-swap, then stores the fitting items and the comments and starts their runs; an item that does not fit its columns is skipped and left on the cursor as its last failure, which stays until a newer failure replaces it; a lost swap writes nothing.
 * @param open The page's transaction.
 * @param feed The claimed feed at the version this page was read from.
 * @param page The page.
 * @param dueSeconds When the feed is due again: the lease while the tick pages on, 0 when it stops with pages left, else its interval.
 * @param options The tick's options.
 * @param decided The page's sightings of fixed cards, and the project whose repository holds each item's commit, decided before this transaction.
 * @returns How many items were stored and runs started with the routes worth logging, or undefined when another poller moved the cursor.
 */
export async function commitPage(
  open: DatabaseTransaction,
  feed: PolledFeed,
  page: PollPage,
  dueSeconds: number,
  options: PollOptions,
  decided: Decided,
): Promise<Result<PageTally | undefined, never>> {
  const checked = page.items.map((item) => ({ item, misfit: misfitOf(item) }));
  const skipped = checked.find((entry) => entry.misfit !== undefined);
  const moved = await open
    .updateTable('cursors')
    .set({
      position: page.next,
      version: sql<number>`version + 1`,
      advanced_at: sql<Date>`now()`,
      failures: 0,
      ...(skipped?.misfit === undefined
        ? {}
        : { last_failure: stampedFailure(skippedFacts(skipped.item, skipped.misfit)) }),
      due_at: sql<Date>`now() + make_interval(secs => ${dueSeconds})`,
    })
    .where('feed_id', '=', feed.feed_id)
    .where('version', '=', feed.version)
    .executeTakeFirst();
  if (moved.numUpdatedRows !== 1n) return ok(undefined);
  const fitting = checked.flatMap((entry) => (entry.misfit === undefined ? [entry.item] : []));
  return ok(await storeAll(open, feed, fitting, page.comments ?? [], options, decided));
}
