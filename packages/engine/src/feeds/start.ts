import {
  err,
  ok,
  problem,
  runId,
  upstreamId,
  type FeedItem,
  type FoundCard,
  type MemberId,
  type Problem,
  type ProjectId,
  type Result,
  type RunId,
  type Trust,
} from '@edgar/core';
import {
  jsonb,
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { owe } from '../delivery/owe';
import { requesterOf } from '../delivery/people';
import { errors } from '../error';
import { createRun, type CreatedRun, type NewRun } from '../store/runs';
import { againOf, familyRuns, nextNumber, repeatKey, startedBy } from './family';
import { keepCard } from './filed';
import { feedHome, feedNamed } from './moves';
import { batchingOf, joinBatch, type Batching } from './batches';
import { clean } from './text';
import {
  cardNamed,
  mirrorOf,
  readNaming,
  trackerNaming,
  type Mirror,
  type Names,
  type Naming,
} from './mirror';
import { seenOf, type Sighting } from './recurrence';
import { intake, machineWritten, requesterEmails, rulesOf } from './trust';
import { cleanedOf, filedOf, insertItem, itemInput, misfitOf } from './items';
import type { Readers } from './naming';
import type { PolledFeed, PollOptions, StoredItem } from './types';

/** A run a stored item starts: the run, the card it files on its feed's tracker, if any, and its requester's granted emails, best first. */
interface PlannedRun {
  readonly run: NewRun;
  readonly mirror: Mirror | 'held' | undefined;
  readonly asked: readonly string[];
}

/** A card an item that answers requests names on its feed's tracker, as runOf takes it: the card, `held` while that could not be read, or undefined when it names none. */
type ItemCard = FoundCard | 'held' | undefined;

/**
 * Plans the card a new run files on its feed's tracker, as mirrorOf decides. An item that answers requests, such as a pull request handed over for review, keeps one card across its runs, keyed by the item rather than the run, so a later request writes to the card the first filed; and when it names a card of the tracker, it uses that card by its id, or starts with no card while the tick could not tell, for late filing to name or file it.
 * @param feed The claimed feed: its project, its mount and that mount's kind, its tracker and label.
 * @param item The item.
 * @param keys The run's trigger key, and the card the item names, if any.
 * @param kinds The extension kind of every mount, when known.
 * @returns The card, `held`, or undefined when the run files none.
 */
function mirrorFor(
  feed: Pick<PolledFeed, 'project_id' | 'extension' | 'settings' | 'kind'>,
  item: StoredItem,
  keys: { readonly trigger: string; readonly named: ItemCard },
  kinds: ReadonlyMap<string, string> | undefined,
): Mirror | 'held' | undefined {
  const { tracker, label } = feed.settings;
  const filing = {
    mount: feed.extension,
    kind: feed.kind,
    tracker,
    trackerKind: kinds?.get(tracker),
    label,
  };
  const requested = item.request !== undefined;
  const card = requested ? `${feed.extension}:${item.upstreamId}` : keys.trigger;
  const named = requested ? keys.named : undefined;
  const mirrored = {
    title: item.title,
    body: item.body,
    url: item.url,
    machine: machineWritten(item),
    named,
  };
  return mirrorOf(filing, mirrored, `${feed.project_id}:${card}`);
}

/**
 * Builds the run a stored item starts: an outside author gets the read-only mode, and the first finding of a batch starts a run that waits for the rest of its sweep, with no other cards yet.
 * @param feed The claimed feed.
 * @param item The item, its text clipped.
 * @param trust Whether its author is on the team.
 * @param options The workflow, release, budget and deadline.
 * @param batching The finding's batch, or undefined when it is worked alone.
 * @param repeat The run's number when it is not the card's first, and the fixed run whose fix did not hold when the item is seen again on a build that holds it.
 * @param named The card the item names on the feed's tracker, if any.
 * @returns The new run, the card it files on its feed's tracker, if it files one, and the requester's granted emails.
 */
function runOf(
  feed: Pick<
    PolledFeed,
    'project_id' | 'extension' | 'name' | 'settings' | 'slug' | 'kind' | 'home'
  >,
  item: StoredItem,
  trust: Trust,
  options: PollOptions,
  batching: Batching | undefined,
  repeat?: { readonly n: number; readonly of?: RunId },
  named?: ItemCard,
): PlannedRun {
  const workflow = options.workflows.find((candidate) => candidate.name === feed.settings.workflow);
  if (workflow === undefined)
    throw new Error(`feed ${feed.name} was claimed for a workflow this release does not run`);
  const key = `${feed.extension}:${item.upstreamId}`;
  const triggerKey = repeat === undefined ? key : repeatKey(key, repeat.n);
  const tracker = feed.settings.tracker;
  const mirror = mirrorFor(feed, item, { trigger: triggerKey, named }, options.kinds);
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
      ...feedNamed(feed),
      tracker,
      ...cardSettings(mirror),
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
 * The settings a run's card takes: the card and, for a card its item names, that it is named and its short key and link, so notices name it; `held` while it waits for a later tick to name or file one.
 * @param mirror The card, `held`, or undefined when the run files none.
 * @returns The settings' card fields.
 */
function cardSettings(mirror: Mirror | 'held' | undefined) {
  if (mirror === undefined) return {};
  if (mirror === 'held') return { held: true };
  if (mirror.named === undefined) return { card: mirror.id };
  const { key, url } = mirror.named;
  return { card: mirror.id, named: true, filed: { key, url } };
}

/**
 * Reads the card an earlier run of an item that answers requests has on a tracker, so every later run of it keeps that card whatever its text names now.
 * @param open The transaction.
 * @param item The run's project, its tracker and the item's trigger key.
 * @returns The card its item named, `filed` when the earlier run's card was filed, which a later run files again under the same id, or undefined when no earlier run has one.
 */
async function earlierCard(
  open: DatabaseTransaction,
  item: { readonly project: string; readonly tracker: string; readonly key: string },
): Promise<FoundCard | 'filed' | undefined> {
  const row = await open
    .selectFrom('runs')
    .select([
      sql<string>`settings->>'card'`.as('card'),
      sql<unknown>`settings->'filed'`.as('filed'),
      sql<boolean>`settings ? 'named'`.as('named'),
    ])
    .where('project_id', '=', item.project)
    .where(startedBy('runs.trigger_key', item.key))
    .where(sql<string>`settings->>'tracker'`, '=', item.tracker)
    .where(sql<string>`settings->>'card'`, 'is not', null)
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const filed = FiledName.safeParse(row.filed);
  if (!row.named || !filed.success) return 'filed';
  return { id: upstreamId.parse(row.card), ...filed.data };
}

/** The short key and link a named card's settings keep. */
const FiledName = z.object({ key: z.string().min(1), url: z.string().min(1) });

/**
 * Finds the card an item that answers requests names on a feed's tracker: the card an earlier run of it has, else the card its text names as the tick read it.
 * @param open The transaction.
 * @param feed The running feed: its project, mount and tracker.
 * @param item The item, its text cleaned.
 * @param names What the tick read of the cards items name, by tracker, if anything.
 * @returns The card, `held`, or undefined when the run files its own.
 */
async function namedFor(
  open: DatabaseTransaction,
  feed: Pick<PolledFeed, 'project_id' | 'extension' | 'settings'>,
  item: Pick<StoredItem, 'upstreamId' | 'request' | 'title' | 'branch' | 'body'>,
  names: Names | undefined,
): Promise<ItemCard> {
  if (item.request === undefined) return undefined;
  const { tracker } = feed.settings;
  const key = `${feed.extension}:${item.upstreamId}`;
  const earlier = await earlierCard(open, { project: feed.project_id, tracker, key });
  if (earlier === 'filed') return undefined;
  return earlier ?? cardNamed(item, trackerNaming(names, tracker));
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

/** A feed one card is started on, as a card request reads it: what its run and its trust rules need. */
export type CardFeed = Pick<
  PolledFeed,
  'feed_id' | 'project_id' | 'extension' | 'name' | 'settings' | 'slug' | 'kind'
>;

/**
 * Starts the run of one card an Admin asked for, the way a poll does: what a card Edgar filed says is kept on its record, the card is stored once per version under the feed, its trust comes from the feed's rules, and its run takes the trigger key a poll makes, so a later poll of the card finds that run and a card that has a run gets it back. It is worked alone, never batched, whatever its age.
 * @param open The request's transaction.
 * @param feed The feed the card comes from.
 * @param raw The card as the feeder read it.
 * @param options The workflows, release, budget and deadline.
 * @param requester The member who asked for the card, whose run it is; null when nobody is known, and then the card's author is, as on a poll.
 * @param names What was read, before this transaction, of the card the item names on its feed's tracker, if anything.
 * @returns The run and whether it started now, or error_card_own, error_card_closed or error_feed_item_invalid.
 */
export async function startCard(
  open: DatabaseTransaction,
  feed: CardFeed,
  raw: FeedItem,
  options: PollOptions,
  requester: MemberId | null,
  names?: Names,
): Promise<Result<{ readonly runId: RunId; readonly started: boolean }, Problem>> {
  const card = clean(raw.upstreamId);
  const misfit = misfitOf(raw);
  if (misfit !== undefined)
    return err(problem(errors, 'error_feed_item_invalid', { item: card, field: misfit }));
  const filed = await filedOf(open, raw.upstreamId);
  const trust = intake(raw, rulesOf(feed, options), filed);
  const item = cleanedOf(raw);
  if (filed !== undefined) await keepCard(open, item);
  if (trust === 'dropped') return err(problem(errors, 'error_card_own', { card }));
  if (raw.state !== 'open') return err(problem(errors, 'error_card_closed', { card }));
  await insertItem(open, feed, item, trust);
  const named = await namedFor(open, feed, item, names);
  const planned = runOf(feed, item, trust, options, undefined, undefined, named);
  const run = await startRun(open, planned, requester);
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
    home: feeds.runs.home ?? feeds.runs.project_id,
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
 * @param feeds The polled feed, which stored the item, the feed that runs it, the item's recurrence when it is one, and what the tick read of the cards items name, by tracker.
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
    readonly names?: Names | undefined;
  },
  item: StoredItem,
  trust: Trust,
  options: PollOptions,
  row: string,
): Promise<'stored' | 'started'> {
  const { batching, joined, repeat } = await placeOf(open, feeds, item, trust);
  const named =
    joined === undefined ? await namedFor(open, feeds.runs, item, feeds.names) : undefined;
  const run =
    joined === undefined
      ? await startRun(open, runOf(feeds.runs, item, trust, options, batching, repeat, named))
      : { runId: joined, created: false };
  await open
    .updateTable('feed_items')
    .set({ run_id: run.runId, trust })
    .where('id', '=', row)
    .execute();
  return run.created ? 'started' : 'stored';
}

/**
 * Creates a run on behalf of its requester when they are a member, and owes the filing of its card on its feed's tracker when it files one; a card its item names is on the tracker already, and is not filed.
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
  if (run.created && typeof mirror === 'object' && mirror.desired !== undefined)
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
 * Reads the open runs an item of a mount started, or their retries, that have no card while the project's feed of that mount names a tracker other than itself, locked for the transaction and skipping any another one holds when it files them.
 * @param open The transaction, or the database for a read before it.
 * @param mount The polled mount.
 * @param locked Whether to lock the runs.
 * @returns The runs with their feed's tracker and label, their item's link, text, branch and author, and whether it answers requests.
 */
async function openRunsWithoutCard(open: Database, mount: string, locked: boolean) {
  return open
    .selectFrom('runs')
    .innerJoin('feeds', (join) =>
      join
        .on(sql<string>`feeds.project_id`, '=', feedHome('runs'))
        .on(sql<string>`feeds.name`, '=', sql<string>`runs.settings->>'feed'`),
    )
    .select([
      'runs.id',
      'runs.project_id',
      'runs.title',
      'runs.trigger_key',
      'runs.ticket',
      sql<string>`coalesce(runs.input #>> '{item,url}', runs.input #>> '{input,item,url}', '')`.as(
        'url',
      ),
      sql<string>`coalesce(runs.input #>> '{item,body}', runs.input #>> '{input,item,body}', '')`.as(
        'body',
      ),
      sql<string>`coalesce(runs.input #>> '{item,branch}', runs.input #>> '{input,item,branch}', '')`.as(
        'branch',
      ),
      sql<boolean>`coalesce(runs.input #> '{item,request}', runs.input #> '{input,item,request}') IS NOT NULL`.as(
        'requested',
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
    .$if(locked, (query) => query.forNoKeyUpdate('runs').skipLocked())
    .execute();
}

/** An open run late filing reads: its project, title, trigger key and ticket, its item's link, text, branch and author, whether that item answers requests, and its feed's tracker and label. */
type OpenRun = Awaited<ReturnType<typeof openRunsWithoutCard>>[number];

/**
 * Plans the card an open run gets late, as a new run of its item would: an item that answers requests keeps the card keyed by the item, so a later run writes to the card an earlier run filed, and uses by its id a card its title or text names on the tracker, or waits for a later tick while the tick could not tell.
 * @param row The open run.
 * @param mount The polled mount, and the extension kind of every mount.
 * @param mount.extension The polled mount.
 * @param mount.kinds The extension kind of every mount.
 * @param named The card the run's item names on its tracker, if any.
 * @returns The card, `held`, or undefined when the run files none.
 */
function lateMirror(
  row: OpenRun,
  mount: { readonly extension: string; readonly kinds: ReadonlyMap<string, string> },
  named: ItemCard,
): Mirror | 'held' | undefined {
  const filing = {
    mount: mount.extension,
    kind: mount.kinds.get(mount.extension) ?? mount.extension,
    tracker: row.tracker,
    trackerKind: mount.kinds.get(row.tracker),
    label: row.label ?? undefined,
  };
  const item = {
    title: row.title,
    body: row.body,
    url: row.url,
    machine: machineWritten({ author: { id: row.author, email: undefined } }),
    named,
  };
  const card =
    row.requested && row.ticket !== null ? `${mount.extension}:${row.ticket}` : row.trigger_key;
  return mirrorOf(filing, item, `${row.project_id}:${card}`);
}

/**
 * Reads, before the transaction that files them and without locking them, the cards the items that answer requests of the open runs with no card name on each run's tracker, as a new run's are read.
 * @param database The typed database.
 * @param mount The polled mount.
 * @param readers The tick's readers, if it reads names.
 * @returns What the items name, by tracker, undefined when the tick reads no names, or the database failure.
 */
async function lateNaming(
  database: Database,
  mount: string,
  readers: Readers | undefined,
): Promise<Result<Names | undefined, DatabaseFailure>> {
  if (readers === undefined) return ok(undefined);
  const rows = await read(database, (open) => openRunsWithoutCard(open, mount, false));
  if (!rows.ok) return rows;
  const names = new Map<string, Naming>();
  for (const tracker of new Set(
    rows.value.filter((row) => row.requested).map((row) => row.tracker),
  )) {
    const requests = rows.value.filter((row) => row.requested && row.tracker === tracker);
    names.set(tracker, await readNaming(requests, await readers(tracker)));
  }
  return ok(names);
}

/**
 * Finds the card an open run's item names, as a new run's is found: the card an earlier run of it has, else the card its text names.
 * @param open The transaction.
 * @param row The open run.
 * @param mount The polled mount.
 * @param names What the tick read, by tracker, if anything.
 * @returns The card, `held`, or undefined when the run files its own.
 */
async function lateNamed(
  open: DatabaseTransaction,
  row: OpenRun,
  mount: string,
  names: Names | undefined,
): Promise<ItemCard> {
  if (!row.requested || row.ticket === null) return undefined;
  const item = { project: row.project_id, tracker: row.tracker, key: `${mount}:${row.ticket}` };
  const earlier = await earlierCard(open, item);
  if (earlier === 'filed') return undefined;
  return earlier ?? cardNamed(row, trackerNaming(names, row.tracker));
}

/**
 * Files a card for each open run an item of the polled mount started whose run has none yet while its project's feed of that mount files one for it, such as a run started before the feed named its tracker; a shared mount's runs count in every project that reads it, each by its own feed of that mount. Only the runs an item started count, and their retries: an answer replies where its comment is, a revision writes to its parent's filed card, and a part keeps the card its parent had when it started. A run whose item answers requests gets the card its item's earlier runs filed, or by its id a card its item names, as a new run would; while the tracker could not tell whether its item names a card, it waits for a later tick.
 * shortcut: a retry of a part run counts as a run an item started when its project's feed of the same name files cards; check the retry chain's first key if parts of one change ever get cards of their own. A run another transaction holds is left for the next tick. The run's settings take the feed's tracker and the card, and the card is owed once, as for a new run. A replay files nothing.
 * @param database The typed database.
 * @param feed The polled feed: its mount.
 * @param kinds The extension kind of every mount.
 * @param readers The tick's readers of the cards items name, one per tracker mount, if it reads names.
 * @returns How many runs it gave a card, or the database failure.
 */
export async function fileOpenRuns(
  database: Database,
  feed: Pick<PolledFeed, 'extension'>,
  kinds: ReadonlyMap<string, string> = new Map(),
  readers?: Readers,
): Promise<Result<number, DatabaseFailure>> {
  const names = await lateNaming(database, feed.extension, readers);
  if (!names.ok) return names;
  return transaction(database, async (open) => {
    const rows = await openRunsWithoutCard(open, feed.extension, true);
    const mount = { extension: feed.extension, kinds };
    const owed: { readonly run: RunId; readonly mirror: Mirror }[] = [];
    for (const row of rows) {
      const named = await lateNamed(open, row, feed.extension, names.value);
      const mirror = lateMirror(row, mount, named);
      if (typeof mirror === 'object') owed.push({ run: runId.parse(row.id), mirror });
    }
    for (const { run, mirror } of owed) {
      const settings = jsonb({ tracker: mirror.tracker, ...cardSettings(mirror) });
      await sql`UPDATE runs SET settings = (settings - 'held') || ${settings} WHERE id = ${run}`.execute(
        open,
      );
      if (mirror.desired === undefined) continue;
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
