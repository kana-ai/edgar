import {
  err,
  memberId,
  ok,
  problem,
  runId,
  type FeedItem,
  type MemberId,
  type Problem,
  type ProjectId,
  type Result,
  type RunId,
  type Trust,
} from '@edgar/core';
import {
  jsonb,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import { owe } from '../delivery/owe';
import { errors } from '../error';
import { createRun, type CreatedRun, type NewRun } from '../store/runs';
import { againOf, familyRuns, nextNumber, repeatKey } from './family';
import { batchingOf, joinBatch, type Batching } from './batches';
import { clean } from './text';
import { mirrorOf, type Mirror } from './mirror';
import { seenOf, type Sighting } from './recurrence';
import { intake, machineWritten, requesterEmails, type TrustRules } from './trust';
import { cleanedOf, insertItem, itemInput, misfitOf } from './items';
import type { PolledFeed, PollOptions, StoredItem } from './types';

/** A run a stored item starts: the run, the card it files on its feed's tracker, if any, and its requester's granted emails, best first. */
interface PlannedRun {
  readonly run: NewRun;
  readonly mirror: Mirror | undefined;
  readonly asked: readonly string[];
}

/**
 * Plans the card a new run files on its feed's tracker, as mirrorOf decides.
 * @param feed The claimed feed: its mount and that mount's kind, its tracker and label.
 * @param item The item.
 * @param key The card's key: the run's project and trigger key.
 * @param kinds The extension kind of every mount, when known.
 * @returns The card, or undefined when the run files none.
 */
function mirrorFor(
  feed: Pick<PolledFeed, 'extension' | 'settings' | 'kind'>,
  item: StoredItem,
  key: string,
  kinds: ReadonlyMap<string, string> | undefined,
): Mirror | undefined {
  const { tracker, label } = feed.settings;
  const filing = {
    mount: feed.extension,
    kind: feed.kind,
    tracker,
    trackerKind: kinds?.get(tracker),
    label,
  };
  return mirrorOf(filing, { title: item.title, url: item.url, machine: machineWritten(item) }, key);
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
  const mirror = mirrorFor(feed, item, `${feed.project_id}:${triggerKey}`, options.kinds);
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
      ...(machineWritten(item) ? { source: feed.settings.label ?? feed.extension } : {}),
      ...(batching === undefined ? {} : { batch: batching.kind }),
      intake: keptOf(item),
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
 * What a run keeps of the item that started it, so a retry decides its trust again as intake did: its author, and whether its tracker assigned it to Edgar.
 * @param item The item.
 * @returns The kept facts.
 */
function keptOf(item: StoredItem) {
  const { id, email } = item.author;
  return {
    author: email === undefined ? { id } : { id, email },
    ...(item.assignedToEdgar === true ? { assigned: true } : {}),
  };
}

/**
 * The trust rules of a feed's project.
 * @param feed The feed whose project, extension and trust setting decide.
 * @param options The grants and Edgar's own accounts, as they stand now.
 * @returns The rules.
 */
export function rulesOf(
  feed: Pick<PolledFeed, 'slug' | 'kind' | 'settings'>,
  options: Pick<PollOptions, 'access'>,
): TrustRules {
  return {
    ...options.access,
    project: feed.slug,
    kind: feed.kind,
    teamIncidents: feed.settings.trust === 'team',
    teamAuthors: feed.settings.team_authors,
  };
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
 * Numbers the next run of a batched finding that was worked before, so its new batch never reuses the trigger key an earlier run of it holds.
 * @param open The page's transaction.
 * @param place The finding's id, the mount its runs are keyed by and the project that runs it.
 * @returns The run's number, or undefined when no run of the finding holds its key yet, as when it only rode in another finding's batch.
 */
async function laterRun(
  open: DatabaseTransaction,
  place: { readonly upstreamId: string; readonly extension: string; readonly projectId: ProjectId },
): Promise<{ readonly n: number } | undefined> {
  const family = { key: `${place.extension}:${place.upstreamId}`, ticket: place.upstreamId };
  const runs = await familyRuns(open, family, place.projectId);
  return runs.length === 0 ? undefined : { n: nextNumber(runs) };
}

/**
 * Decides where a stored item goes: the batch it joins or the card's run that takes it, or the run to start, with its number when it is not the card's first: a recurrence of a fixed run, the next run of a card that came back, or a later batch of a finding worked before.
 * @param open The page's transaction.
 * @param feeds The polled feed, the feed that runs it, and the item's recurrence when it is one.
 * @param item The item, its text cleaned.
 * @param trust Whether its author is on the team.
 * @returns The batching, the run that takes it, if any, and the new run's number.
 */
async function placeOf(
  open: DatabaseTransaction,
  feeds: Parameters<typeof runFor>[1],
  item: StoredItem,
  trust: Trust,
): Promise<{
  readonly batching: Batching | undefined;
  readonly joined: RunId | undefined;
  readonly repeat: { readonly n: number; readonly of?: RunId } | undefined;
}> {
  const { recurrence } = feeds;
  const batching =
    recurrence === undefined ? batchingOf(feeds.runs.settings, item, trust) : undefined;
  const place = {
    storedBy: feeds.polled.feed_id,
    upstreamId: item.upstreamId,
    projectId: feeds.runs.project_id,
    feed: feeds.runs.name,
  };
  const keyed = { ...place, extension: feeds.runs.extension };
  if (recurrence !== undefined) {
    const repeat =
      recurrence.kind === 'again'
        ? { n: recurrence.n }
        : { n: recurrence.n, of: recurrence.fixed.id };
    return { batching, joined: undefined, repeat };
  }
  if (batching === undefined) {
    const card = Object.keys(seenOf(item)).length === 0;
    const again = card ? await againOf(open, keyed, item) : undefined;
    if (again?.kind === 'newest') return { batching, joined: again.run, repeat: undefined };
    return {
      batching,
      joined: undefined,
      repeat: again === undefined ? undefined : { n: again.n },
    };
  }
  const batched = await joinBatch(open, place, batching, { item, rider: itemInput(item) });
  if (batched.kind === 'joined') return { batching, joined: batched.run, repeat: undefined };
  return {
    batching,
    joined: undefined,
    repeat: batched.again ? await laterRun(open, keyed) : undefined,
  };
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
export async function runFor(
  open: DatabaseTransaction,
  feeds: {
    readonly polled: PolledFeed;
    readonly runs: PolledFeed;
    readonly recurrence: Exclude<Sighting, { readonly kind: 'told' }> | undefined;
  },
  item: StoredItem,
  trust: Trust,
  options: PollOptions,
  row: string,
): Promise<'stored' | 'started'> {
  const { batching, joined, repeat } = await placeOf(open, feeds, item, trust);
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
 * Reads, locked for this transaction and skipping any another one holds, the open runs an item of a mount started, or their retries, that have no card while the project's feed of that mount names a tracker other than itself.
 * @param open The transaction.
 * @param mount The polled mount.
 * @returns The runs with their feed's tracker and label, their item's link and its author.
 */
async function openRunsWithoutCard(open: DatabaseTransaction, mount: string) {
  return open
    .selectFrom('runs')
    .innerJoin('feeds', (join) =>
      join
        .onRef('feeds.project_id', '=', 'runs.project_id')
        .on(sql<string>`feeds.name`, '=', sql<string>`runs.settings->>'feed'`),
    )
    .select([
      'runs.id',
      'runs.project_id',
      'runs.title',
      'runs.trigger_key',
      sql<string>`coalesce(runs.input #>> '{item,url}', runs.input #>> '{input,item,url}', '')`.as(
        'url',
      ),
      sql<string>`coalesce(runs.settings #>> '{intake,author,id}', '')`.as('author'),
      sql<string>`feeds.settings->>'tracker'`.as('tracker'),
      sql<string | null>`feeds.settings->>'label'`.as('label'),
    ])
    .where('feeds.extension', '=', mount)
    .where('feeds.archived_at', 'is', null)
    .where(sql<string>`feeds.settings->>'tracker'`, 'not in', [
      sql<string>`'none'`,
      sql<string>`feeds.extension`,
    ])
    .where(sql<string>`runs.workflow`, '=', sql<string>`feeds.settings->>'workflow'`)
    .where((where) =>
      where.or([
        where(sql<string>`runs.trigger_key`, 'like', sql<string>`feeds.extension || ':%'`),
        where('runs.retry_of', 'is not', null),
      ]),
    )
    .where('runs.status', 'not in', ['succeeded', 'failed', 'cancelled'])
    .where(sql<string>`runs.settings->>'card'`, 'is', null)
    .where(sql<string>`runs.settings->>'replay'`, 'is', null)
    .forNoKeyUpdate('runs')
    .skipLocked()
    .execute();
}

/**
 * Files a card for each open run an item of the polled mount started whose run has none yet while its project's feed of that mount files one for it, such as a run started before the feed named its tracker; a shared mount's runs count in every project that reads it, each by its own feed of that mount. Only the runs an item started count, and their retries: an answer replies where its comment is, a revision writes to its parent's filed card, and a part keeps the card its parent had when it started.
 * shortcut: a retry of a part run counts as a run an item started when its project's feed of the same name files cards; check the retry chain's first key if parts of one change ever get cards of their own. A run another transaction holds is left for the next tick. The run's settings take the feed's tracker and the card, and the card is owed once, as for a new run. A replay files nothing.
 * @param database The typed database.
 * @param feed The polled feed: its mount.
 * @param kinds The extension kind of every mount.
 * @returns How many runs it owed a card for, or the database failure.
 */
export async function fileOpenRuns(
  database: Database,
  feed: Pick<PolledFeed, 'extension'>,
  kinds: ReadonlyMap<string, string> = new Map(),
): Promise<Result<number, DatabaseFailure>> {
  return transaction(database, async (open) => {
    const rows = await openRunsWithoutCard(open, feed.extension);
    const kind = kinds.get(feed.extension) ?? feed.extension;
    const owed = rows.flatMap((row) => {
      const filing = {
        mount: feed.extension,
        kind,
        tracker: row.tracker,
        trackerKind: kinds.get(row.tracker),
        label: row.label ?? undefined,
      };
      const item = {
        title: row.title,
        url: row.url,
        machine: machineWritten({ author: { id: row.author, email: undefined } }),
      };
      const mirror = mirrorOf(filing, item, `${row.project_id}:${row.trigger_key}`);
      return mirror === undefined ? [] : [{ run: runId.parse(row.id), mirror }];
    });
    for (const { run, mirror } of owed) {
      await sql`UPDATE runs SET settings = settings || ${jsonb({ tracker: mirror.tracker, card: mirror.id })} WHERE id = ${run}`.execute(
        open,
      );
      await owe(open, {
        extension: mirror.tracker,
        target: mirror.id,
        slot: 'file',
        desired: mirror.desired,
        runId: run,
      });
    }
    return ok(owed.length);
  });
}
