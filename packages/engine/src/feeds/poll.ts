import {
  err,
  feedPosition,
  memberId,
  ok,
  problem,
  projectId,
  runId,
  silenceReason,
  type CallFailure,
  type FeedComment,
  type FeedItem,
  type Feeder,
  type FeedPosition,
  type MemberId,
  type MicroUsd,
  type PollPage,
  type Problem,
  type Result,
  type RunId,
  type Trust,
} from '@edgar/core';
import {
  jsonb,
  parseRow,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { noAnswer } from '../delivery/drain';
import { enqueueHealth } from '../delivery/notify';
import { owe } from '../delivery/owe';
import { enqueueSilence } from '../delivery/silence';
import { errors } from '../error';
import type { Workflow } from '../steps/define';
import { cancelRun } from '../store/cancel';
import { failureJson, type FailureFacts } from '../store/guard';
import { createRun, type CreatedRun, type NewRun } from '../store/runs';
import { cardClosedSignal, sendSignal } from '../store/signals';
import { againOf, repeatKey, startedBy } from './family';
import { batchingOf, joinBatch, type Batching } from './batches';
import { clean, clipBytes, storeComments } from './comments';
import { mirrorOf, type Mirror } from './mirror';
import {
  feedsOf,
  leadOf,
  ownerOf,
  routeOf,
  type ProjectFeed,
  type RouteNote,
  type Routing,
} from './routes';
import { feedSettings } from './sync';
import { endTakenRuns } from './taken';
import {
  seenOf,
  sightingKey,
  sightingsOf,
  tell,
  type FixChecks,
  type Sighting,
} from './recurrence';
import { intake, requesterEmails, trustOf, type TrustRules } from './trust';

/** A feeder and the extension it comes from, such as github, which decides whether its author ids are GitHub ids. */
interface MountedFeeder {
  readonly feeder: Feeder;
  readonly kind: string;
}

/** What one poll tick needs: the feeders by mount, the workflows this release runs, who is on the team, what each run gets, the bounds of the tick, the routing of each mount several projects share, and what a sighting of a fixed card is checked against; with no checks, a sighting links to its card's run as any new version does. */
export interface PollOptions {
  readonly feeders: ReadonlyMap<string, MountedFeeder>;
  readonly workflows: readonly Workflow[];
  readonly access: Omit<TrustRules, 'project' | 'kind' | 'teamIncidents'>;
  readonly release: string;
  readonly budget: MicroUsd;
  readonly deadlineSeconds: number;
  readonly timeoutSeconds: number;
  readonly maxPages: number;
  readonly signal: AbortSignal;
  readonly routes?: ReadonlyMap<string, Routing> | undefined;
  readonly fixes?: FixChecks | undefined;
}

/** A sighting that started no run while the run that fixed its card writes back nowhere, so nobody was told: the item, the fixed run and why. */
interface UntoldNote {
  readonly item: string;
  readonly run: RunId;
  readonly reason: string;
}

/** What one tick did to one feed: pages committed, items stored, runs started, how it ended, the items of a shared mount that routed nowhere or whose labels named two projects, the sightings told to no card, and the items closed upstream again on a person's earlier word, when there were any; `takenCheck` is the code of the failure that kept the tick from learning which waiting cards a person took. */
export interface PollTally {
  readonly feed: string;
  readonly pages: number;
  readonly stored: number;
  readonly started: number;
  readonly outcome: 'caught_up' | 'more' | 'lost' | 'failed';
  readonly routing?: readonly RouteNote[];
  readonly untold?: readonly UntoldNote[];
  readonly renewed?: readonly string[];
  readonly takenCheck?: string;
}

/** What the items of one page are routed with: each project's feed on the polled mount, by slug, the routes worth logging, the sightings of fixed cards decided before the page's transaction, those told to no card, and the items closed upstream again. */
interface PageRoutes {
  readonly feeds: ReadonlyMap<string, ProjectFeed>;
  readonly notes: RouteNote[];
  readonly sightings: ReadonlyMap<string, Sighting>;
  readonly untold: UntoldNote[];
  readonly renewed: string[];
}

/** Where an item goes: the feed of the project that runs it, none when it routes nowhere, and the route worth logging, if any. */
interface Target {
  readonly feed: PolledFeed | undefined;
  readonly note: RouteNote | undefined;
}

/** What one committed page did. */
interface PageTally {
  readonly stored: number;
  readonly started: number;
  readonly notes: readonly RouteNote[];
  readonly untold: readonly UntoldNote[];
  readonly renewed: readonly string[];
}

interface ClaimRow {
  readonly feed_id: string;
  readonly position: string | null;
  readonly version: number;
  readonly failures: number;
  readonly project_id: string;
  readonly extension: string;
  readonly name: string;
  readonly settings: unknown;
  readonly poll_seconds: number;
  readonly slug: string;
  readonly created_at: Date;
}

const claimedFeed = z.strictObject({
  feed_id: z.uuid(),
  position: feedPosition.nullable(),
  version: z.int().min(1),
  failures: z.int().min(0),
  project_id: projectId,
  extension: z.string(),
  name: z.string(),
  settings: feedSettings,
  poll_seconds: z.int().min(10),
  slug: z.string(),
  created_at: z.date(),
});

type ClaimedFeed = z.output<typeof claimedFeed>;

type PolledFeed = ClaimedFeed & { readonly kind: string };

type StoredItem = Omit<FeedItem, 'title' | 'body' | 'comments' | 'links'> & {
  readonly title: string;
  readonly body: string;
  readonly comments: readonly string[];
  readonly links: readonly string[];
};

const titleBytes = 4096;
const bodyBytes = 65_536;
const commentBytes = 8192;
const linkBytes = 2048;
const findingBytes = 500;
const findingLimit = 100;
const contextItems = 50;
const columnCharacters = 300;
const backoffCapSeconds = 3600;
const nul = String.fromCodePoint(0);

/**
 * How long a claimed feed stays out of other pollers' reach: every page of the tick at its full timeout.
 * @param options The page bound and the timeout.
 * @returns The lease in seconds.
 */
function leaseSeconds(options: PollOptions): number {
  return options.maxPages * options.timeoutSeconds;
}

/**
 * Claims the feed due longest, pushing its due time forward by the tick's lease before any vendor call, so one worker polls a feed at a time; correctness still comes from the cursor's compare-and-swap. A mount several projects share is polled only by its lead project's feed, so the vendor is read once per interval.
 * @param open The claim's transaction.
 * @param options The feeders and workflows this release serves; feeds needing others are left alone.
 * @returns The claimed feed row, or undefined when nothing is due.
 */
async function claimFeed(
  open: DatabaseTransaction,
  options: PollOptions,
): Promise<ClaimRow | undefined> {
  const extensions = [...options.feeders.keys()];
  const workflows = options.workflows.map((workflow) => workflow.name);
  const shared = [...(options.routes ?? new Map<string, Routing>())];
  const mounts = shared.map(([mount]) => mount);
  const leads = shared.map(([, routing]) => leadOf(routing) ?? '');
  const claimed = await sql<ClaimRow>`
    UPDATE cursors c SET due_at = now() + make_interval(secs => ${leaseSeconds(options)})
    FROM feeds f, projects p, (
      SELECT k.feed_id FROM cursors k
      JOIN feeds e ON e.id = k.feed_id
      JOIN projects q ON q.id = e.project_id
      WHERE k.due_at <= now() AND e.archived_at IS NULL AND e.status = 'active' AND q.archived_at IS NULL
        AND e.extension = ANY(${extensions}::text[]) AND e.settings->>'workflow' = ANY(${workflows}::text[])
        AND NOT EXISTS (SELECT 1 FROM unnest(${mounts}::text[], ${leads}::text[]) AS s(mount, lead) WHERE s.mount = e.extension AND s.lead <> q.slug)
      ORDER BY k.due_at, k.feed_id
      LIMIT 1
      FOR UPDATE OF k SKIP LOCKED
    ) next
    WHERE c.feed_id = next.feed_id AND f.id = c.feed_id AND p.id = f.project_id
    RETURNING c.feed_id, c.position, c.version, c.failures, f.project_id, f.extension, f.name, f.settings, f.poll_seconds, p.slug, f.created_at`.execute(
    open,
  );
  return claimed.rows[0];
}

/**
 * Turns failure facts into a cursor's last failure, stamped with the database's time, so an Admin sees when it happened.
 * @param failure What failed.
 * @returns The stored JSON.
 */
function stampedFailure(failure: FailureFacts) {
  return sql<JsonValue>`${jsonb(failureJson(failure))} || jsonb_build_object('at', now())`;
}

/** How many polls in a row fail before people hear the feed is unhealthy. */
const unhealthyFailures = 3;

/**
 * Records a failed poll on the cursor without moving it: one more failure, the failure itself, and a due time backed off from the interval; the third failure in a row queues one notice that the feed is unhealthy, naming the failure's code only.
 * @param database The typed database.
 * @param feed The claimed feed.
 * @param failure What failed.
 * @returns Nothing, or the database failure.
 */
async function recordFailure(
  database: Database,
  feed: ClaimRow,
  failure: FailureFacts,
): Promise<Result<void, DatabaseFailure>> {
  const delay = Math.min(
    Math.max(backoffCapSeconds, feed.poll_seconds),
    feed.poll_seconds * 2 ** Math.min(feed.failures + 1, 16),
  );
  return transaction(database, async (open) => {
    const cursor = await open
      .updateTable('cursors')
      .set({
        failures: sql<number>`least(failures + 1, 32767)`,
        last_failure: stampedFailure(failure),
        due_at: sql<Date>`now() + make_interval(secs => ${delay})`,
      })
      .where('feed_id', '=', feed.feed_id)
      .where('version', '=', feed.version)
      .returning(['failures', 'advanced_at'])
      .executeTakeFirst();
    if (cursor?.failures === unhealthyFailures)
      await enqueueHealth(open, {
        runId: null,
        dedupeKey: `health:unhealthy:${feed.feed_id}:${cursor.advanced_at.toISOString()}`,
        state: 'unhealthy',
        summary: `The ${feed.extension} feed ${feed.name} of project ${feed.slug} failed ${unhealthyFailures} polls in a row. The last failure was ${failure.code ?? failure.kind}.`,
      });
    return ok(undefined);
  });
}

/**
 * Finds the first field of an item that no cleaning makes fit its column: an id or version outside 1 to 300 characters or holding NUL, or a URL holding NUL.
 * @param item The item as the feeder read it.
 * @returns The field's name, or undefined when the item fits.
 */
function misfitOf(item: FeedItem): string | undefined {
  const columns = {
    'upstream id': item.upstreamId,
    version: item.version,
    'author id': item.author.id,
  };
  const bad = Object.entries(columns).find(([, text]) => {
    const length = Array.from(text).length;
    return length < 1 || length > columnCharacters || text.includes(nul);
  });
  if (bad !== undefined) return bad[0];
  return item.url.includes(nul) ? 'url' : undefined;
}

/**
 * The failure a skipped item leaves on its cursor.
 * @param item The item.
 * @param field The field that does not fit.
 * @returns The failure facts.
 */
function skippedFacts(item: FeedItem, field: string): FailureFacts {
  const skipped = problem(errors, 'error_feed_item_invalid', {
    item: clean(item.upstreamId),
    field,
  });
  return { ...skipped, retry: 'permanent', progress: 'refused' };
}

/**
 * Whether an item starts a run: it is open, and it changed after the feed was created, so a new feed stores the history it sweeps without starting runs for it; both feeders version an item by its updated time, and a version that is not a time starts none.
 * @param feed The claimed feed.
 * @param item The item.
 * @returns Whether to start a run.
 */
function wakes(feed: ClaimedFeed, item: Pick<FeedItem, 'state' | 'version'>): boolean {
  return item.state === 'open' && Date.parse(item.version) > feed.created_at.getTime();
}

/**
 * Whether an item cancels the runs of its card: it is closed, and it changed after the feed was created, so a new feed's sweep of old closed cards cancels nothing.
 * @param feed The claimed feed.
 * @param item The item.
 * @returns Whether to cancel its runs.
 */
function closes(feed: ClaimedFeed, item: Pick<FeedItem, 'state' | 'version'>): boolean {
  return item.state !== 'open' && Date.parse(item.version) > feed.created_at.getTime();
}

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
async function cancelClosed(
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

/**
 * Cleans and bounds the comments and links a feeder gave an item.
 * @param raw The item as the feeder read it.
 * @returns The item's comments and links, none when the feeder gave none.
 */
function contextOf(raw: FeedItem): Pick<StoredItem, 'comments' | 'links'> {
  return {
    comments: (raw.comments ?? [])
      .slice(0, contextItems)
      .map((text) => clipBytes(clean(text), commentBytes)),
    links: (raw.links ?? [])
      .slice(0, contextItems)
      .map((link) => clipBytes(clean(link), linkBytes)),
  };
}

/**
 * Cleans and bounds the stable keys of the findings a feeder gave an item, each once.
 * @param raw The item as the feeder read it.
 * @returns The keys, none when the feeder gave none.
 */
function findingsOf(raw: FeedItem): readonly string[] {
  const keys = (raw.findings ?? []).map((key) => clipBytes(clean(key), findingBytes));
  return [...new Set(keys)].filter((key) => key !== '').slice(0, findingLimit);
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
 * Whose request the item is, as a run carries it: their name and address cleaned and bounded, and nobody when no name is left.
 * @param item The item.
 * @returns The run's requestedBy, or nothing.
 */
function requestedOf(item: StoredItem) {
  const person = item.requestedBy;
  if (person === undefined) return {};
  const name = clipBytes(clean(person.name), 200);
  if (name.trim() === '') return {};
  const email = person.email === undefined ? undefined : clipBytes(clean(person.email), 320);
  return { requestedBy: { name, ...(email === undefined ? {} : { email }) } };
}

/** The card a feeder run carries in its input, so a workflow's input schema can be checked against every key the feed may store. */
export type RunItem = ReturnType<typeof itemInput>;

/**
 * The item as a run carries it, its text plain stored text, with its short key, whose request it is, comments and links when the feeder gave them, so a run of an item with none carries the shape it had before they existed.
 * @param item The item, its text clipped.
 * @returns The run's copy of the item.
 */
function itemInput(item: StoredItem) {
  return {
    upstreamId: item.upstreamId,
    ...(item.key === undefined ? {} : { key: clipBytes(clean(item.key), 100) }),
    version: item.version,
    authorId: item.author.id,
    title: item.title,
    body: item.body,
    labels: [...item.labels],
    url: item.url,
    state: item.state,
    ...seenOf(item),
    ...requestedOf(item),
    ...(item.findings === undefined || item.findings.length === 0
      ? {}
      : { findings: [...item.findings] }),
    ...(item.comments.length === 0 ? {} : { comments: [...item.comments] }),
    ...(item.links.length === 0 ? {} : { links: [...item.links] }),
  };
}

/** A run a stored item starts: the run, the card it files on its feed's tracker, if any, and its requester's granted emails, best first. */
interface PlannedRun {
  readonly run: NewRun;
  readonly mirror: Mirror | undefined;
  readonly asked: readonly string[];
}

/**
 * Builds the run a stored item starts: an outside author gets the read-only mode, and the first finding of a batch starts a run that waits for the rest of its sweep, with no other cards yet.
 * @param feed The claimed feed.
 * @param item The item, its text clipped.
 * @param trust Whether its author is on the team.
 * @param options The workflow, release, budget and deadline.
 * @param batching The finding's batch, or undefined when it is worked alone.
 * @param repeat The run's number when it is not the card's first, and the fixed run whose fix did not hold when the item is seen again on a build that holds it.
 * @returns The new run, the card it files on its feed's tracker, if it files one, and the requester's granted emails.
 */
function runOf(
  feed: Pick<PolledFeed, 'project_id' | 'extension' | 'name' | 'settings' | 'slug' | 'kind'>,
  item: StoredItem,
  trust: Trust,
  options: PollOptions,
  batching: Batching | undefined,
  repeat?: { readonly n: number; readonly of?: RunId },
): PlannedRun {
  const workflow = options.workflows.find((candidate) => candidate.name === feed.settings.workflow);
  if (workflow === undefined)
    throw new Error(`feed ${feed.name} was claimed for a workflow this release does not run`);
  const key = `${feed.extension}:${item.upstreamId}`;
  const triggerKey = repeat === undefined ? key : repeatKey(key, repeat.n);
  const tracker = feed.settings.tracker;
  const mirror = mirrorOf(
    { mount: feed.extension, tracker },
    item,
    `${feed.project_id}:${triggerKey}`,
  );
  const run: NewRun = {
    projectId: feed.project_id,
    workflow,
    release: options.release,
    triggerKey,
    title: item.title,
    ticket: item.upstreamId,
    requestedBy: null,
    budget: options.budget,
    deadline: new Date(Date.now() + options.deadlineSeconds * 1000),
    settings: {
      mode: trust === 'team' ? 'feeder_team' : 'feeder_outside',
      feed: feed.name,
      tracker,
      ...(mirror === undefined ? {} : { card: mirror.id }),
      ...(batching === undefined ? {} : { batch: batching.kind }),
    },
    input: {
      trust,
      item: itemInput(item),
      ...(batching === undefined ? {} : { riders: [] }),
      ...(repeat?.of === undefined ? {} : { recurrenceOf: repeat.of }),
    },
    actor: { kind: 'feeder', id: feed.name },
    ...(item.priority === undefined ? {} : { priority: item.priority }),
    ...(batching === undefined
      ? {}
      : { readyAt: new Date(Date.now() + batching.wait_minutes * 60_000) }),
  };
  return { run, mirror, asked: requesterEmails(item, rulesOf(feed, options)) };
}

/**
 * The trust rules of a feed's project.
 * @param feed The feed whose project, extension and trust setting decide.
 * @param options The tick's grants and Edgar's own accounts.
 * @returns The rules.
 */
function rulesOf(
  feed: Pick<PolledFeed, 'slug' | 'kind' | 'settings'>,
  options: PollOptions,
): TrustRules {
  return {
    ...options.access,
    project: feed.slug,
    kind: feed.kind,
    teamIncidents: feed.settings.trust === 'team',
  };
}

/**
 * Finds the feed that runs an item: the polled feed on a mount no other project feeds from; on a shared mount, the project that already ran the card keeps it, and otherwise its route decides. A route to nowhere or by a label conflict is worth logging.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param item The item, its text cleaned.
 * @param options The routing of each shared mount.
 * @param page Each project's feed on the mount.
 * @returns The target, its feed keeping the polled feed's row, cursor and mount.
 */
async function targetOf(
  open: DatabaseTransaction,
  feed: PolledFeed,
  item: StoredItem,
  options: PollOptions,
  page: PageRoutes,
): Promise<Target> {
  const routing = options.routes?.get(feed.extension);
  if (routing === undefined) return { feed, note: undefined };
  const owner = await ownerOf(open, feed.extension, item.upstreamId, routing);
  const route = owner === undefined ? routeOf(item, routing) : undefined;
  const project = owner ?? route?.project;
  const found = project === undefined ? undefined : page.feeds.get(project);
  const noted = route !== undefined && (route.project === undefined || route.conflict === true);
  return {
    feed: found === undefined ? undefined : { ...feed, ...found },
    note: noted ? { ...route, item: item.upstreamId } : undefined,
  };
}

/**
 * Cleans and bounds the text of an item a feeder read, as it is stored and as its run carries it.
 * @param raw The item as the feeder read it.
 * @returns The item, its text cleaned and clipped.
 */
function cleanedOf(raw: FeedItem): StoredItem {
  return {
    ...raw,
    title: clipBytes(clean(raw.title), titleBytes),
    body: clipBytes(clean(raw.body), bodyBytes),
    labels: raw.labels.map(clean),
    findings: findingsOf(raw),
    ...contextOf(raw),
  };
}

/**
 * Stores one version of an item under a feed, once.
 * @param open The transaction.
 * @param feed The feed that read it.
 * @param item The item, its text cleaned.
 * @param trust Whether its author is on the team.
 * @returns The new row's id, or undefined when that version is stored already.
 */
async function insertItem(
  open: DatabaseTransaction,
  feed: Pick<PolledFeed, 'feed_id'>,
  item: StoredItem,
  trust: Trust,
): Promise<{ readonly id: string } | undefined> {
  return open
    .insertInto('feed_items')
    .values({
      feed_id: feed.feed_id,
      upstream_id: item.upstreamId,
      upstream_version: item.version,
      author_id: item.author.id,
      trust,
      title: item.title,
      body: item.body,
      state: item.state,
      assigned_to_edgar: item.assignedToEdgar === true,
    })
    .onConflict((conflict) =>
      conflict.columns(['feed_id', 'upstream_id', 'upstream_version']).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
}

/** A feed one card is started on, as a card request reads it: what its run and its trust rules need. */
export type CardFeed = Pick<
  PolledFeed,
  'feed_id' | 'project_id' | 'extension' | 'name' | 'settings' | 'slug' | 'kind'
>;

/**
 * Starts the run of one card an Admin asked for, the way a poll does: the card is stored once per version under the feed, its trust comes from the feed's rules, and its run takes the trigger key a poll makes, so a later poll of the card finds that run and a card that has a run gets it back. It is worked alone, never batched, whatever its age.
 * @param open The request's transaction.
 * @param feed The feed the card comes from.
 * @param raw The card as the feeder read it.
 * @param options The workflows, release, budget and deadline.
 * @param requester The member who asked for the card, whose run it is; null when nobody is known, and then the card's author is, as on a poll.
 * @returns The run and whether it started now, or error_card_own, error_card_closed or error_feed_item_invalid.
 */
export async function startCard(
  open: DatabaseTransaction,
  feed: CardFeed,
  raw: FeedItem,
  options: PollOptions,
  requester: MemberId | null,
): Promise<Result<{ readonly runId: RunId; readonly started: boolean }, Problem>> {
  const card = clean(raw.upstreamId);
  const misfit = misfitOf(raw);
  if (misfit !== undefined)
    return err(problem(errors, 'error_feed_item_invalid', { item: card, field: misfit }));
  const trust = intake(raw, rulesOf(feed, options));
  if (trust === 'dropped') return err(problem(errors, 'error_card_own', { card }));
  if (raw.state !== 'open') return err(problem(errors, 'error_card_closed', { card }));
  const item = cleanedOf(raw);
  await insertItem(open, feed, item, trust);
  const run = await startRun(open, runOf(feed, item, trust, options, undefined), requester);
  await open
    .updateTable('feed_items')
    .set({ run_id: run.runId })
    .where('feed_id', '=', feed.feed_id)
    .where('upstream_id', '=', item.upstreamId)
    .where('upstream_version', '=', item.version)
    .where('run_id', 'is', null)
    .execute();
  return ok({ runId: run.runId, started: run.created });
}

/**
 * Stores one fitting item once per version under the polled feed, and starts its run, with the trust, workflow and tracker of the project it routes to, when it wakes one there; a replayed version, Edgar's own item and a self-wake are skipped.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param raw The item as the feeder read it.
 * @param options The tick's options.
 * @param page Each project's feed on the mount, where an item that routed nowhere or by a label conflict is noted, and the page's sightings of fixed cards.
 * @returns skipped, stored (no run, routed nowhere, a sighting the fixed card is told of, or an existing run took the new version), or started.
 */
async function storeItem(
  open: DatabaseTransaction,
  feed: PolledFeed,
  raw: FeedItem,
  options: PollOptions,
  page: PageRoutes,
): Promise<'skipped' | 'stored' | 'started'> {
  const trust = intake(raw, rulesOf(feed, options));
  if (trust === 'dropped') return 'skipped';
  const item = cleanedOf(raw);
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
    if (sighting.fixed.card === undefined)
      page.untold.push({ item: item.upstreamId, run: sighting.fixed.id, reason: sighting.reason });
    else await tell(open, sighting, new Date());
    return 'stored';
  }
  const owned = trustOf(raw, rulesOf(target.feed, options));
  const feeds = { polled: feed, runs: target.feed, recurrence: sighting };
  return runFor(open, feeds, item, owned, options, inserted.id);
}

/**
 * Starts the run a stored item wakes, or puts a batched finding into the run of its batch, and links the item's row to that run; a sighting whose fix did not hold starts a recurrence of the fixed run, never batched; a card that already ran links to its newest run, or starts its next run when it came back after that run finished.
 * @param open The page's transaction.
 * @param feeds The polled feed, which stored the item, the feed that runs it, and the item's recurrence when it is one.
 * @param item The item, its text cleaned.
 * @param trust Whether its author is on the team, by the running feed's rules.
 * @param options The tick's options.
 * @param row The item's stored row.
 * @returns started when it began a run, stored when an existing run took it.
 */
async function runFor(
  open: DatabaseTransaction,
  feeds: {
    readonly polled: PolledFeed;
    readonly runs: PolledFeed;
    readonly recurrence: Extract<Sighting, { readonly kind: 'recurred' }> | undefined;
  },
  item: StoredItem,
  trust: Trust,
  options: PollOptions,
  row: string,
): Promise<'stored' | 'started'> {
  const { recurrence } = feeds;
  const batching =
    recurrence === undefined ? batchingOf(feeds.runs.settings, item, trust) : undefined;
  const place = {
    storedBy: feeds.polled.feed_id,
    upstreamId: item.upstreamId,
    projectId: feeds.runs.project_id,
    feed: feeds.runs.name,
  };
  const card = batching === undefined && Object.keys(seenOf(item)).length === 0;
  const again =
    card && recurrence === undefined
      ? await againOf(open, { ...place, extension: feeds.runs.extension }, item)
      : undefined;
  const joined =
    batching === undefined
      ? again?.kind === 'newest'
        ? again.run
        : undefined
      : await joinBatch(open, place, batching, itemInput(item));
  const repeat =
    recurrence === undefined
      ? again?.kind === 'again'
        ? { n: again.n }
        : undefined
      : { n: recurrence.n, of: recurrence.fixed.id };
  const run =
    joined === undefined
      ? await startRun(open, runOf(feeds.runs, item, trust, options, batching, repeat))
      : { runId: joined, created: false };
  await open
    .updateTable('feed_items')
    .set({ run_id: run.runId, trust })
    .where('id', '=', row)
    .execute();
  return run.created ? 'started' : 'stored';
}

/**
 * Finds the member a run is on behalf of, so it uses their own keys: the first of the requester's granted emails that a member who is not archived signed in with.
 * @param open The page's transaction.
 * @param emails The requester's granted emails, best first, lowercase as grants and members hold them.
 * @returns The member, or null for nobody.
 */
async function requesterOf(
  open: DatabaseTransaction,
  emails: readonly string[],
): Promise<MemberId | null> {
  if (emails.length === 0) return null;
  const rows = await open
    .selectFrom('members')
    .select(['id', 'email'])
    .where('email', 'in', emails)
    .where('archived_at', 'is', null)
    .execute();
  const found = emails.flatMap((email) => rows.filter((row) => row.email === email));
  return found[0] === undefined ? null : memberId.parse(found[0].id);
}

/**
 * Creates a run on behalf of its requester when they are a member, and owes the filing of its card on its feed's tracker when it files one.
 * @param open The page's transaction.
 * @param planned The run, the card it files and the requester's granted emails.
 * @param requester The member who asked for the run, such as an Admin who asked for a card; null to find the requester from the item.
 * @returns The created run.
 */
async function startRun(
  open: DatabaseTransaction,
  planned: PlannedRun,
  requester: MemberId | null = null,
): Promise<CreatedRun> {
  const requestedBy = requester ?? (await requesterOf(open, planned.asked));
  const run = await createRun(open, { ...planned.run, requestedBy });
  const { mirror } = planned;
  if (run.created && mirror !== undefined)
    await owe(open, {
      extension: mirror.tracker,
      target: mirror.id,
      slot: 'file',
      desired: mirror.desired,
      runId: run.runId,
    });
  return run;
}

/**
 * Stores a page's fitting items, then its comments, starting the runs they wake.
 * @param open The page's transaction.
 * @param feed The claimed feed.
 * @param items The items that fit their columns.
 * @param comments The page's comments.
 * @param options The tick's options.
 * @param sightings The page's sightings of fixed cards.
 * @returns How many items and comments were stored and runs started, and the routes worth logging.
 */
async function storeAll(
  open: DatabaseTransaction,
  feed: PolledFeed,
  items: readonly FeedItem[],
  comments: readonly FeedComment[],
  options: PollOptions,
  sightings: ReadonlyMap<string, Sighting>,
): Promise<PageTally> {
  const notes: RouteNote[] = [];
  const untold: UntoldNote[] = [];
  const renewed: string[] = [];
  const tally = { stored: 0, started: 0, notes, untold, renewed };
  const routing = options.routes?.get(feed.extension);
  const names = options.workflows.map((workflow) => workflow.name);
  const feeds = await feedsOf(open, feed, routing, names);
  const page = { feeds, notes, sightings, untold, renewed };
  const outcomes = [];
  for (const item of items) outcomes.push(await storeItem(open, feed, item, options, page));
  outcomes.push(...(await storeComments(open, feed, comments, options, page.feeds)));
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
 * @param sightings The page's sightings of fixed cards, decided before this transaction.
 * @returns How many items were stored and runs started with the routes worth logging, or undefined when another poller moved the cursor.
 */
async function commitPage(
  open: DatabaseTransaction,
  feed: PolledFeed,
  page: PollPage,
  dueSeconds: number,
  options: PollOptions,
  sightings: ReadonlyMap<string, Sighting>,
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
  return ok(await storeAll(open, feed, fitting, page.comments ?? [], options, sightings));
}

/**
 * Reads one page under the tick's timeout; a feeder that ignores the signal still ends the wait.
 * @param feeder The feeder.
 * @param position Where to resume.
 * @param options The timeout and the stop signal.
 * @returns The page, or the failure.
 */
async function fetchPage(
  feeder: Feeder,
  position: FeedPosition | null,
  options: PollOptions,
): Promise<Result<PollPage, CallFailure>> {
  const signal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(options.timeoutSeconds * 1000),
  ]);
  const stopped = new Promise<Result<PollPage, CallFailure>>((resolve) => {
    signal.addEventListener('abort', () => resolve(err(noAnswer)), { once: true });
  });
  return Promise.race([feeder.poll(position, signal), stopped]);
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
  const signal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(options.timeoutSeconds * 1000),
  ]);
  return sightingsOf(
    database,
    { extension: feed.extension, project: shared ? undefined : feed.project_id },
    waking,
    { checks: options.fixes, signal },
  );
}

/**
 * Reads pages from the claimed feed and commits each, until it is caught up, its cursor repeats, another poller wins, a call fails, or the page bound is reached.
 * @param database The typed database.
 * @param feed The claimed feed.
 * @param options The tick's options.
 * @returns The tally, or the database failure.
 */
async function pages(
  database: Database,
  feed: ClaimedFeed,
  options: PollOptions,
): Promise<Result<PollTally, DatabaseFailure>> {
  const mounted = options.feeders.get(feed.extension);
  if (mounted === undefined)
    throw new Error(`feed ${feed.name} was claimed for a feeder this release does not serve`);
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
  let current: PolledFeed = { ...feed, kind: mounted.kind };
  while (tally.pages < options.maxPages && !options.signal.aborted) {
    const page = await fetchPage(mounted.feeder, current.position, options);
    if (!page.ok) return failed(database, current, page.error, summary());
    const sightings = await sightingsFor(database, current, page.value, options);
    if (!sightings.ok) return failed(database, current, sightings.error, summary());
    const decided = sightings.value;
    if (decided === undefined) return ok({ ...summary(), outcome: 'more' });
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
 * Records a failure on the cursor and ends the tick.
 * @param database The typed database.
 * @param feed The claimed feed at its current version.
 * @param failure What failed.
 * @param tally What the tick did before it failed.
 * @returns The failed tally, or the database failure that kept the failure from being recorded.
 */
async function failed(
  database: Database,
  feed: ClaimRow,
  failure: FailureFacts,
  tally: Omit<PollTally, 'outcome'>,
): Promise<Result<PollTally, DatabaseFailure>> {
  const recorded = await recordFailure(database, feed, failure);
  return recorded.ok ? ok({ ...tally, outcome: 'failed' }) : recorded;
}

/**
 * Runs one poll tick: claims the feed due longest and reads it page by page, each page committed with its items, runs and cursor in one transaction, then ends the waiting runs of the cards a person took; a failure of that last check is named in the tally and fails nothing.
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
  const polled = await pages(database, parsed.value, options);
  if (!polled.ok) return polled;
  const feeder = options.feeders.get(row.extension)?.feeder;
  const taken = await endTakenRuns(database, parsed.value, feeder, options);
  return taken.ok ? polled : ok({ ...polled.value, takenCheck: taken.error.code });
}
