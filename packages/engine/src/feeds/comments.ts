import {
  commentCharacters,
  ok,
  projectId,
  runId,
  untrusted,
  upstreamId,
  type Assignee,
  type FeedComment,
  type MemberId,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  read,
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { owe } from '../delivery/owe';
import { requesterOf } from '../delivery/people';
import type { Workflow, WorkflowTrigger } from '../steps/define';
import { notReplay } from '../store/replay';
import { createRun } from '../store/runs';
import { heldSignal, sendSignal } from '../store/signals';
import { z } from 'zod';
import { sql } from 'kysely';
import { feedSettings } from './sync';
import { faultOf, type WatchFailure } from './faults';
import type { CommentFeed, CommentOptions } from './intake';
import { answerQuestion, askingRun } from './questions';
import { endedRun, type Reopening } from './reopen';
import {
  attemptsOf,
  liveAttempt,
  revisableById,
  revisableRun,
  type Revisable,
  type Revision,
} from './revisions';
import { fedBy } from './moves';
import { filedEdgars } from './taken';
import { leadOf, ownerOf, type ProjectFeed } from './routes';
import { keep, link, type Kept } from './rows';
import { answerRun, editRun, reopenRun, reviseRun } from './runs';
import { commentIntake, teamEmails, type TrustRules } from './trust';
import type { StoredItem } from './types';

/** What makes a comment a question for Edgar when its feed names nothing else. */
export const defaultMentions: readonly string[] = ['@edgar'];

/** What an assignee write asks a tracker for: the card assigned to Edgar's own account. */
const adoptDesired = 'self';

/** One page's place for a comment: the revisions so far, by revised run, the cards picked back up so far, by ended run, this comment's outcome slot, and the comments each card's item carries into the run it started in this page. */
interface Page {
  readonly revisions: Map<string, Revision>;
  readonly reopenings: Map<string, Reopening>;
  readonly slot: number;
  readonly woken: ReadonlyMap<string, readonly string[]>;
}

/**
 * Tells whether text names Edgar: one of the handles or words, case aside, standing alone rather than inside a longer word or handle.
 * @param text The comment's text.
 * @param words The handles, such as @edgar, or marker words.
 * @returns True when one of them appears.
 */
export function mentioned(text: string, words: readonly string[]): boolean {
  const lowered = text.toLowerCase();
  return words.some((word) => {
    const escaped = word.toLowerCase().replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^\\w@])${escaped}(?![\\w-])`).test(lowered);
  });
}

/**
 * Tells whether a comment is talk between people rather than words for Edgar: it does not mention Edgar, and it is a reply in a thread a person started without asking Edgar, or it addresses another person. A fact the feeder could not tell never makes a comment talk.
 * @param comment The comment.
 * @param words The handles or words that mention Edgar.
 * @returns True for talk, which neither revises a run nor picks a card back up.
 */
function talk(comment: FeedComment, words: readonly string[]): boolean {
  if (mentioned(comment.body, words)) return false;
  const thread = comment.thread;
  const personal =
    thread !== undefined && !thread.startedByEdgar && !mentioned(thread.firstComment ?? '', words);
  return personal || comment.addressesOthers === true;
}

/**
 * Names the workflows whose runs a comment never revises: the ones a comment starts, and the ones that are not revisable, such as a review of a person's pull request.
 * @param options The intake's options, with the workflows.
 * @returns The names.
 */
function triggeredNames(options: CommentOptions): readonly string[] {
  return options.workflows
    .filter((workflow) => workflow.triggers.length > 0 || !workflow.revisable)
    .map((workflow) => workflow.name);
}

/**
 * Finds the workflow a trigger starts among the ones this worker runs.
 * @param options The intake's options, with the workflows.
 * @param trigger The trigger: a revising comment or a question.
 * @returns The workflow, or undefined when no workflow this worker runs starts on it.
 */
function workflowFor(options: CommentOptions, trigger: WorkflowTrigger): Workflow | undefined {
  return options.workflows.find((workflow) => workflow.triggers.includes(trigger));
}

/**
 * Stores a page's comments once per comment id under the polled feed, then acts on each in every project that reads the mount, with that project's feed, as long as it was written after that feed was created, each run keyed on a comment id: a team member's comment on a run waiting on a person answers its question; the page's team comments other than talk between people (a reply in a thread a person started without asking Edgar, or a comment that opens by addressing another person, neither mentioning Edgar) on a run ready to merge or parked after its draft, with no revision of it under way, start one revise run keyed on the newest of them, listing them all, and on a busy run are kept for it until it rests in its merge wait, so only one run writes to the branch at a time; the page's team comments on a card Edgar filed for a run that ended without a merged change, while no run of that card moves and the card was still Edgar's when each was read, start one retry of that run keyed on the newest of them, carrying them all; otherwise a comment that mentions Edgar starts an answer run, unless its card's item carries it into a run the page started, which reads it there; a team member's request to take a card adopts it. Each run a comment starts records as its requester the member its newest comment's author is, by the grants that put them on the team, so what it says back reaches that person. On a mount several projects share, a comment acts in one project only. Edgar's own comments and old ones never act, and an outside author never revises or adopts.
 * @param open The page's transaction.
 * @param feed The comments' feed.
 * @param raws The comments as the feeder read them, oldest first.
 * @param options The workflows, trust rules, release, budget and deadline.
 * @param feeds Each project's feed on the mount, by slug; the polled feed alone on a mount one project reads.
 * @param woken The comments each card's item carries into the run it started in this page, by card.
 * @returns One outcome per comment: skipped, stored (no run), started, or signalled (a waiting question took it).
 */
export async function storeComments(
  open: DatabaseTransaction,
  feed: CommentFeed,
  raws: readonly FeedComment[],
  options: CommentOptions,
  feeds: ReadonlyMap<string, ProjectFeed>,
  woken: ReadonlyMap<string, readonly string[]> = new Map(),
): Promise<('skipped' | 'stored' | 'started' | 'signalled')[]> {
  const outcomes: ('skipped' | 'stored' | 'started' | 'signalled')[] = [];
  const revisions = new Map<string, Revision>();
  const reopenings = new Map<string, Reopening>();
  const speakers = [...feeds.values()].map((found) => ({ ...feed, ...found }));
  for (const raw of raws) {
    const kept = await keep(open, feed, raw, options);
    const page = { revisions, reopenings, slot: outcomes.length, woken };
    outcomes.push(
      kept === undefined ? 'skipped' : await actEach(open, speakers, kept, page, options),
    );
  }
  await finished(open, { revisions, reopenings }, outcomes, options);
  return outcomes;
}

/**
 * Starts the runs a page's comments gathered once the page is read: one revision per revised run and one retry per card picked back up, each recording who asked, and marks the newest comment of each as started.
 * @param open The page's transaction.
 * @param page The page's revisions and retries, by run.
 * @param outcomes Each comment's outcome, by slot.
 * @param options The workflows, trust rules, release, budget and deadline.
 * @returns Once every run started.
 */
async function finished(
  open: DatabaseTransaction,
  page: Pick<Page, 'revisions' | 'reopenings'>,
  outcomes: ('skipped' | 'stored' | 'started' | 'signalled')[],
  options: CommentOptions,
): Promise<void> {
  for (const revision of page.revisions.values())
    if (await startRevision(open, revision, options)) outcomes[revision.slot] = 'started';
  for (const reopening of page.reopenings.values()) {
    const run = reopenRun(reopening, options);
    if (run === undefined) continue;
    const requestedBy = await askerOf(open, reopening.feed, newest(reopening.comments), options);
    const created = await createRun(open, { ...run, requestedBy });
    await link(open, reopening.items, created.runId);
    if (created.created) outcomes[reopening.slot] = 'started';
  }
}

/**
 * Picks cards Edgar filed back up for a person's edit to their title or description, after the page's comments, so a card a comment picked back up in the same page takes the edit in that one run: in each project that reads the mount, where the version is open and newer than that project's feed, the card's run that ended without a merged change, with nothing of the card or its item still moving, starts again from its start as a team comment would start it, its trust decided again and its item taking the card's text, once per edited version, and only when the run it starts from did not carry that text yet. Nobody is recorded as its requester, since the tracker does not say who edited the card.
 * @param open The page's transaction.
 * @param feed The polled feed.
 * @param edits The filed cards the page read, their text cleaned.
 * @param options The workflows, trust rules, release, budget and deadline.
 * @param feeds Each project's feed on the mount, by slug.
 * @returns One outcome per card: started, or skipped.
 */
export async function storeEdits(
  open: DatabaseTransaction,
  feed: CommentFeed,
  edits: readonly StoredItem[],
  options: CommentOptions,
  feeds: ReadonlyMap<string, ProjectFeed>,
): Promise<('skipped' | 'started')[]> {
  const triggered = triggeredNames(options);
  const speakers = [...feeds.values()].map((found) => ({ ...feed, ...found }));
  const outcomes: ('skipped' | 'started')[] = [];
  for (const item of edits) {
    const newer = speakers.filter((each) => Date.parse(item.version) > each.created_at.getTime());
    let outcome: 'skipped' | 'started' = 'skipped';
    const card = { tracker: feed.mount ?? feed.extension, id: item.upstreamId };
    const picks = item.state === 'open' && (await filedEdgars(open, card, holderOf(item)));
    for (const speaker of picks ? newer : []) {
      const ended = await endedRun(open, speaker, item.upstreamId, { ...options, triggered });
      if (ended === undefined) continue;
      const run = editRun(ended, homed(speaker, ended.project_id), item.upstreamId, options);
      if (run !== undefined && (await createRun(open, run)).created) outcome = 'started';
    }
    outcomes.push(outcome);
  }
  return outcomes;
}

/**
 * Starts the revise run of one run for its comments, keyed on the newest, recording who asked, and links their feed items to it.
 * @param open The transaction.
 * @param revision The run revised, the feed and the comments.
 * @param options The workflows, trust rules, release, budget and deadline.
 * @returns True when a new run started.
 */
async function startRevision(
  open: DatabaseTransaction,
  revision: Revision,
  options: CommentOptions,
): Promise<boolean> {
  const workflow = workflowFor(options, 'revise');
  const run = workflow === undefined ? undefined : reviseRun(workflow, revision, options);
  if (run === undefined) return false;
  const requestedBy = await askerOf(open, revision.feed, newest(revision.comments), options);
  const created = await createRun(open, { ...run, requestedBy });
  await link(open, revision.items, created.runId);
  return created.created;
}

/** A feed row as the comment intake reads it, for a run's comments or a kept comment. */
export const StoredFeed = z.object({
  feed_id: z.string(),
  project_id: projectId,
  extension: z.string(),
  name: z.string(),
  slug: z.string(),
  created_at: z.date(),
  settings: feedSettings,
});

/** Who had the card a kept comment is on when the feeder read it, as its signal keeps it. */
const HeldHolder = z.union([
  z.object({ kind: z.enum(['edgar', 'nobody']) }),
  z.object({
    kind: z.literal('person'),
    person: z.object({ name: z.string(), email: z.string().nullable() }),
  }),
]);

/** A comment kept for a busy run: its feed item and mount, and what its revision reads besides the stored text. */
const HeldComment = z.object({
  item: z.string(),
  mount: z.string().nullable(),
  commentId: z.string(),
  on: z.string(),
  onUrl: z.string(),
  author: z.object({ id: z.string(), email: z.string().nullable() }),
  url: z.string(),
  createdAt: z.string(),
  source: z.enum(['card', 'pull']),
  holder: HeldHolder.optional(),
});

/**
 * Keeps a team member's comment for a run that is busy, as while it runs CI, a CI repair, a catch-up or a revision: one signal on that run per comment, which no step waits on and the intake marks taken once it acted on it, so the comment is acted on once, in order: its revision starts once the run or a retry of it rests, and a run that ends first has it acted on as a comment on an ended run.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param parent The busy run.
 * @param kept The stored comment.
 * @param release The release that keeps it.
 * @returns stored.
 */
async function held(
  open: DatabaseTransaction,
  feed: CommentFeed,
  parent: Revisable,
  kept: Kept,
  release: string,
): Promise<'stored'> {
  const { comment } = kept;
  const sent = await sendSignal(open, {
    runId: runId.parse(parent.id),
    name: heldSignal,
    dedupeKey: comment.commentId,
    payload: {
      item: kept.item,
      mount: feed.mount ?? null,
      commentId: comment.commentId,
      on: comment.on,
      onUrl: comment.onUrl,
      author: { id: comment.author.id, email: comment.author.email ?? null },
      url: comment.url,
      createdAt: comment.createdAt,
      source: comment.source,
      ...(comment.holder === undefined ? {} : { holder: keptHolder(comment.holder) }),
    },
    sender: { kind: 'engine', id: 'comments' },
    release,
  });
  if (!sent.ok)
    throw new Error('a comment could not be kept for its busy run', { cause: sent.error });
  return 'stored';
}

/** A comment kept for a busy run, as the intake reads it again: its signal, what its revision reads, its stored text and its feed. */
type Waiting = z.infer<typeof HeldComment> & {
  readonly signal: string;
  readonly body: string;
  readonly feed: string;
};

/**
 * Reads the comments kept for a run and for every run it retries that no run took yet, oldest first.
 * @param open The transaction.
 * @param run The run.
 * @returns The kept comments.
 */
async function keptFor(open: DatabaseTransaction, run: RunId): Promise<Waiting[]> {
  const rows = await open
    .selectFrom('signals')
    .innerJoin('feed_items', (join) =>
      join.on(sql`feed_items.id::text`, '=', sql`signals.payload->>'item'`),
    )
    .select(['signals.id', 'signals.payload', 'feed_items.body', 'feed_items.feed_id'])
    .where('signals.run_id', 'in', await attemptsOf(open, run))
    .where('signals.name', '=', heldSignal)
    .where('signals.status', '=', 'kept')
    .where('feed_items.run_id', 'is', null)
    .orderBy('signals.created_at')
    .orderBy('signals.id')
    .execute();
  return rows.flatMap((row) => {
    const parsed = HeldComment.safeParse(row.payload);
    const kept = { signal: row.id, body: row.body, feed: row.feed_id };
    return parsed.success ? [{ ...parsed.data, ...kept }] : [];
  });
}

/**
 * Claims kept comments: marks taken those still kept, so no later or concurrent pass acts on them again, and returns only the ones this call took.
 * @param open The transaction.
 * @param kept The kept comments read.
 * @returns The comments this call took, in their order.
 */
async function claimed(
  open: DatabaseTransaction,
  kept: readonly Waiting[],
): Promise<readonly Waiting[]> {
  if (kept.length === 0) return [];
  const rows = await open
    .updateTable('signals')
    .set({ status: 'taken' })
    .where(
      'id',
      'in',
      kept.map((entry) => entry.signal),
    )
    .where('status', '=', 'kept')
    .returning('id')
    .execute();
  const ids = new Set(rows.map((row) => row.id));
  return kept.filter((entry) => ids.has(entry.signal));
}

/**
 * Starts the revision of a run that rests, in its merge wait or parked, from the comments kept while it or a run it retries was busy, once, with no revision of it under way; each comment is marked taken and its feed item links to the revision.
 * @param open The transaction.
 * @param parent The run.
 * @param options The workflows, trust rules, release, budget, deadline and each mount's extension kind.
 * @returns True when a revision started.
 */
export async function takeHeld(
  open: DatabaseTransaction,
  parent: RunId,
  options: CommentOptions,
): Promise<boolean> {
  const revisable = await revisableById(open, parent);
  if (revisable === undefined || !revisable.resting) return false;
  const kept = await keptFor(open, parent);
  const last = kept.at(-1);
  if (last === undefined) return false;
  const feed = await heldFeed(open, last.feed, last.mount, options);
  if (feed === undefined) return false;
  const mine = await claimed(open, kept);
  if (mine.length === 0) return false;
  const revision: Revision = {
    parent: revisable,
    feed,
    comments: mine.map(heldComment),
    items: mine.map((entry) => entry.item),
    slot: 0,
  };
  return startRevision(open, revision, options);
}

/**
 * Acts on every comment kept for a busy run once nothing will take it there: a run that rests while parked, or a retry of it that does, starts its revision from them; a run that ended, with no retry of it still going, has them acted on as comments now, oldest first, so a team reply restarts a card Edgar filed and a mention is answered; comments for a run still busy, or resting in its merge wait, whose pull watch takes them, wait. Each run settles in its own transaction, so one that fails is reported and the others, and the watch pass after them, go on.
 * @param database The typed database.
 * @param options The workflows, trust rules, release, budget, deadline and each mount's extension kind.
 * @returns How many runs the comments started and each run whose comments could not be settled, with why; or the database failure of reading which runs have kept comments.
 */
export async function settleKept(
  database: Database,
  options: CommentOptions,
): Promise<Result<KeptTally, DatabaseFailure>> {
  const rows = await read(database, (open) => keptRuns(open));
  if (!rows.ok) return rows;
  let started = 0;
  const failures: WatchFailure[] = [];
  for (const row of rows.value) {
    const settled = await transaction(database, async (open) =>
      ok(await settleRun(open, row, options)),
    );
    if (settled.ok) started += settled.value;
    else failures.push({ ...faultOf('kept', settled.error), runId: row.id });
  }
  return ok({ started, failures });
}

/** What one sweep of kept comments did: the runs it started, and each run whose comments failed to settle. */
export type KeptTally = { readonly started: number; readonly failures: readonly WatchFailure[] };

/**
 * The runs with comments kept for them that nothing else takes now: parked or ended, oldest kept comment first.
 * @param reader The database.
 * @returns Each run and its state.
 */
async function keptRuns(
  reader: Database,
): Promise<readonly { readonly id: RunId; readonly status: string }[]> {
  const rows = await reader
    .selectFrom('signals')
    .innerJoin('runs', 'runs.id', 'signals.run_id')
    .select(['runs.id', 'runs.status'])
    .where('signals.name', '=', heldSignal)
    .where('signals.status', '=', 'kept')
    .where('runs.status', 'in', ['parked', 'succeeded', 'failed', 'cancelled'])
    .groupBy(['runs.id', 'runs.status'])
    .orderBy(sql`min(signals.created_at)`)
    .execute();
  return rows.map((row) => ({ id: runId.parse(row.id), status: row.status }));
}

/**
 * Settles the comments kept for one run, as `settleKept` says.
 * @param open The run's own transaction.
 * @param row The run and its state.
 * @param options The workflows, trust rules, release, budget, deadline and each mount's extension kind.
 * @returns How many runs its comments started.
 */
async function settleRun(
  open: DatabaseTransaction,
  row: { readonly id: RunId; readonly status: string },
  options: CommentOptions,
): Promise<number> {
  const attempt =
    row.status === 'parked' ? { id: row.id, status: 'parked' } : await liveAttempt(open, row.id);
  if (attempt === undefined) return actedAgain(open, row.id, options);
  if (attempt.status !== 'parked') return 0;
  return (await takeHeld(open, attempt.id, options)) ? 1 : 0;
}

/**
 * Acts on the comments kept for a run that ended as comments written now, oldest first, after marking them taken, so each is acted on once: they revise another run that holds the pull request or the card, pick back up a card Edgar filed, or start an answer run for a mention, and never answer the question of a run, which was asked after they were written.
 * @param open The transaction.
 * @param run The run that ended.
 * @param options The workflows, trust rules, release, budget, deadline and each mount's extension kind.
 * @returns How many runs they started.
 */
async function actedAgain(
  open: DatabaseTransaction,
  run: RunId,
  options: CommentOptions,
): Promise<number> {
  const kept = await claimed(open, await keptFor(open, run));
  const page = { revisions: new Map(), reopenings: new Map(), woken: new Map() };
  const outcomes: ('skipped' | 'stored' | 'started' | 'signalled')[] = [];
  for (const entry of kept) {
    const feed = await heldFeed(open, entry.feed, entry.mount, options);
    const comment: Kept = {
      comment: heldComment(entry),
      trust: 'team',
      item: entry.item,
      late: true,
    };
    const slot = { ...page, slot: outcomes.length };
    outcomes.push(feed === undefined ? 'skipped' : await act(open, feed, comment, slot, options));
  }
  await finished(open, page, outcomes, options);
  return outcomes.filter((outcome) => outcome === 'started').length;
}

/**
 * Makes a kept comment the comment the intake read again.
 * @param entry The kept comment, with its stored text.
 * @returns The comment.
 */
function heldComment(entry: Waiting): FeedComment {
  return {
    commentId: entry.commentId,
    on: upstreamId.parse(entry.on),
    onUrl: entry.onUrl,
    author: { id: entry.author.id, email: entry.author.email ?? undefined },
    body: untrusted(entry.body),
    url: entry.url,
    createdAt: entry.createdAt,
    source: entry.source,
    ...(entry.holder === undefined ? {} : { holder: heldHolder(entry.holder) }),
  };
}

/**
 * Keeps who had a comment's card on the signal that keeps the comment, as JSON holds it.
 * @param holder Who had the card.
 * @returns What the signal keeps.
 */
function keptHolder(holder: Assignee): z.input<typeof HeldHolder> {
  if (holder.kind !== 'person') return { kind: holder.kind };
  return {
    kind: 'person',
    person: { name: holder.person.name, email: holder.person.email ?? null },
  };
}

/**
 * Reads who had a kept comment's card back from its signal.
 * @param kept What the signal keeps.
 * @returns Who had the card.
 */
function heldHolder(kept: z.output<typeof HeldHolder>): Assignee {
  if (kept.kind !== 'person') return { kind: kept.kind };
  return {
    kind: 'person',
    person: { name: kept.person.name, email: kept.person.email ?? undefined },
  };
}

/**
 * Reads the feed a kept comment came from, as the intake read it.
 * @param open The transaction.
 * @param feedId The feed's id.
 * @param mount The mount the comment was read on, when it was not the feed's own.
 * @param options Each mount's extension kind.
 * @returns The feed, or undefined when it is archived or no longer parses.
 */
async function heldFeed(
  open: DatabaseTransaction,
  feedId: string,
  mount: string | null,
  options: CommentOptions,
): Promise<CommentFeed | undefined> {
  const row = await open
    .selectFrom('feeds')
    .innerJoin('projects', 'projects.id', 'feeds.project_id')
    .select(['feeds.id as feed_id', 'feeds.project_id', 'feeds.extension', 'feeds.name'])
    .select(['feeds.settings', 'feeds.created_at', 'projects.slug'])
    .where('feeds.id', '=', feedId)
    .where('feeds.archived_at', 'is', null)
    .executeTakeFirst();
  const parsed = StoredFeed.safeParse(row);
  if (!parsed.success) return undefined;
  const on = mount ?? parsed.data.extension;
  const kind = options.kinds.get(on) ?? on;
  return { ...parsed.data, kind, ...(mount === null ? {} : { mount }) };
}

/**
 * Picks the newest of the comments a run is keyed on, as the run's own trigger key does.
 * @param comments The comments.
 * @returns The newest, or undefined for none.
 */
function newest(comments: readonly FeedComment[]): FeedComment | undefined {
  return comments
    .toSorted((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
    .at(-1);
}

/**
 * The trust rules a comment is read by in one project.
 * @param feed The project's feed of the comment's mount.
 * @param options The grants and Edgar's own accounts.
 * @returns The rules.
 */
function rulesFor(feed: CommentFeed, options: CommentOptions): TrustRules {
  return { ...options.access, project: feed.slug, kind: feed.kind };
}

/**
 * Finds the person a comment's author is, so the run it starts records who asked: the current member who signed in with the author's first granted email, by the same grants that put the author on the team, a GitHub author by the id their grant names.
 * @param open The page's transaction.
 * @param feed The project's feed the comment acts in.
 * @param comment The comment, if any.
 * @param options The grants and Edgar's own accounts.
 * @returns The member, or null for an author off the team or no such member.
 */
async function askerOf(
  open: DatabaseTransaction,
  feed: CommentFeed,
  comment: FeedComment | undefined,
  options: CommentOptions,
): Promise<MemberId | null> {
  if (comment === undefined) return null;
  return requesterOf(open, teamEmails(comment.author, rulesFor(feed, options)));
}

/**
 * Tells whether a run this page started for the comment's card carries the comment in its item, word for word as the feeder clipped it, so that run reads it and no answer run is owed.
 * @param page The page, with the comments each started card's item carries.
 * @param comment The comment.
 * @returns True when the started run carries it.
 */
function carried(page: Page, comment: FeedComment): boolean {
  const texts = page.woken.get(comment.on) ?? [];
  const clipped = Array.from(comment.body).slice(0, commentCharacters).join('');
  return clipped.length > 0 && texts.includes(clipped);
}

/**
 * Tells whether this feed's project acts for a card on its mount: always on a mount no other project feeds from; on a shared mount, the project that already ran the card, else the mount's lead project, so a comment acts in one project only.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param card The card's upstream id.
 * @param options The routing of each shared mount.
 * @returns True when this feed's project acts.
 */
async function speaksFor(
  open: DatabaseTransaction,
  feed: CommentFeed,
  card: string,
  options: CommentOptions,
): Promise<boolean> {
  const routing = options.routes?.get(feed.extension);
  if (routing === undefined) return true;
  const owner = (await ownerOf(open, feed.extension, card, routing)) ?? leadOf(routing);
  return owner === feed.slug;
}

/**
 * Takes a card a team member asked Edgar to work on: owes the card's assignee to Edgar's own account on the feed's mount, durable in the page's transaction and owed once, because the comment is stored once; the next poll of a mount that selects Edgar's cards then takes it. An outside author's request changes nothing, since a card assigned to Edgar runs as the team's.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param kept The stored comment.
 * @param options The routing of each shared mount.
 * @returns stored.
 */
async function adopt(
  open: DatabaseTransaction,
  feed: CommentFeed,
  kept: Kept,
  options: CommentOptions,
): Promise<'stored'> {
  if (kept.trust !== 'team' || !(await speaksFor(open, feed, kept.comment.on, options)))
    return 'stored';
  await owe(open, {
    extension: feed.extension,
    target: kept.comment.on,
    slot: 'assignee',
    desired: adoptDesired,
    runId: null,
  });
  return 'stored';
}

/**
 * Acts on one comment in each project that reads its mount, as that project's feed would: skipped where it was written before the feed was created, with the author's trust in that project; the comment's outcome is the first one other than stored.
 * @param open The page's transaction.
 * @param speakers Each project's feed on the mount, keeping the polled feed's row.
 * @param kept The stored comment.
 * @param page The page's revisions and retries so far, by run, this comment's outcome slot, and the comments each card's item carries into the run it started.
 * @param options The workflows, trust rules, release, budget and deadline.
 * @returns stored, started, or signalled.
 */
async function actEach(
  open: DatabaseTransaction,
  speakers: readonly CommentFeed[],
  kept: Kept,
  page: Page,
  options: CommentOptions,
): Promise<'stored' | 'started' | 'signalled'> {
  let outcome: 'stored' | 'started' | 'signalled' = 'stored';
  for (const speaker of speakers) {
    if (!(Date.parse(kept.comment.createdAt) > speaker.created_at.getTime())) continue;
    const trust = commentIntake(kept.comment, rulesFor(speaker, options));
    if (trust === 'dropped') continue;
    const acted = await act(open, speaker, { ...kept, trust }, page, options);
    if (outcome === 'stored') outcome = acted;
  }
  return outcome;
}

/**
 * Adds a comment to the page's comments that join one run, such as a revision, keyed on that run, so the page starts one run for them all.
 * @param entries The page's entries, by run.
 * @param id The run's id.
 * @param fresh The entry to start when the page has none for that run yet.
 * @param kept The stored comment.
 * @param slot This comment's outcome slot, which the newest takes.
 * @returns stored, since the run starts once the page is read.
 */
function gather<
  Entry extends { readonly comments: FeedComment[]; readonly items: string[]; slot: number },
>(entries: Map<string, Entry>, id: string, fresh: Entry, kept: Kept, slot: number): 'stored' {
  const entry = entries.get(id) ?? fresh;
  entry.comments.push(kept.comment);
  entry.items.push(kept.item);
  entry.slot = slot;
  entries.set(id, entry);
  return 'stored';
}

/**
 * Acts on a team member's comment about a run: it answers the open question of the run it is about, unless it was kept while its run was busy, since that question came after it, or, unless it is talk between people, joins the page's revision of a revisable run that rests, or is kept for one that is busy, or, on a card Edgar filed for a run that ended without a merged change, joins the page's retry of that run while the card was still Edgar's when the comment was read.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param kept The stored comment.
 * @param page The page's revisions and retries so far, by run, and this comment's outcome slot.
 * @param options The workflows and release.
 * @returns signalled, stored when it waits for its run, or undefined when no run takes it.
 */
async function joinRun(
  open: DatabaseTransaction,
  feed: CommentFeed,
  kept: Kept,
  page: Page,
  options: CommentOptions,
): Promise<'stored' | 'signalled' | undefined> {
  const { comment, item } = kept;
  const asking = kept.late === true ? undefined : await askingRun(open, feed, comment);
  const answered =
    asking === undefined ? undefined : await answerQuestion(open, feed, asking, comment, options);
  if (answered !== undefined) {
    await link(open, [item], answered);
    return 'signalled';
  }
  if (talk(comment, feed.settings.mentions ?? defaultMentions)) return undefined;
  const triggered = triggeredNames(options);
  const parent = await revisableRun(open, feed, comment, triggered);
  if (parent !== undefined && workflowFor(options, 'revise') !== undefined) {
    if (!parent.resting) return held(open, feed, parent, kept, options.release);
    const at = homed(feed, parent.project_id);
    const fresh = page.revisions.get(parent.id) ?? (await firstKept(open, parent, at));
    return gather(page.revisions, parent.id, fresh, kept, page.slot);
  }
  const ended = await endedRun(open, feed, comment.on, { ...options, triggered });
  if (ended === undefined || !(await edgarsCard(open, feed, comment))) return undefined;
  const reopening = {
    ended,
    feed: homed(feed, ended.project_id),
    comments: [],
    items: [],
    slot: 0,
  };
  return gather(page.reopenings, ended.id, reopening, kept, page.slot);
}

/**
 * Tells who holds a filed card as the feeder read it with the card's text: Edgar's own account, the person it is assigned to, or nobody.
 * @param item The card as the feeder read it.
 * @returns Who holds it.
 */
function holderOf(item: StoredItem): Assignee {
  if (item.assignedToEdgar === true) return { kind: 'edgar' };
  if (item.assigneeEmail === undefined) return { kind: 'nobody' };
  return { kind: 'person', person: { name: item.assigneeEmail, email: item.assigneeEmail } };
}

/**
 * Tells whether the card Edgar filed that a comment is on was still Edgar's when the comment was read, so a person who took the card never has a run start on it: assigned to Edgar, or held by the person, or nobody, that a run of the card handed it to; a comment whose feeder cannot tell who had the card starts nothing, never a run on a guess.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param comment The comment.
 * @returns True when the card was Edgar's.
 */
async function edgarsCard(
  open: DatabaseTransaction,
  feed: CommentFeed,
  comment: FeedComment,
): Promise<boolean> {
  if (comment.holder === undefined) return false;
  const card = { tracker: feed.mount ?? feed.extension, id: comment.on };
  return filedEdgars(open, card, comment.holder);
}

/**
 * The comment's feed as the run it found sees it: in that run's project, so a run a comment starts for a card moved to a project that reads no feed of its mount starts there, under the same feed.
 * @param feed The comment's feed.
 * @param project The found run's project.
 * @returns The feed, in that project.
 */
function homed(feed: CommentFeed, project: string): CommentFeed {
  if (project === feed.project_id) return feed;
  return { ...feed, project_id: projectId.parse(project), home: feed.home ?? feed.project_id };
}

/**
 * Finds the project the card's newest run under the feed lives in, so an answer run on a card moved to a project that reads no feed of its mount starts there, beside the run it answers about.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param card The card's id.
 * @returns The feed, in that project, or as it is when the card has no run under it.
 */
async function cardHome(
  open: DatabaseTransaction,
  feed: CommentFeed,
  card: string,
): Promise<CommentFeed> {
  const newest = await open
    .selectFrom('runs')
    .select('project_id')
    .where(fedBy('runs', feed.home ?? feed.project_id))
    .where('ticket', '=', card)
    .where(sql<boolean>`settings->>'feed' = ${feed.name}`)
    .where(notReplay('runs'))
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return newest === undefined ? feed : homed(feed, newest.project_id);
}

/**
 * Starts a page's revision of a run that rests with the comments kept for it while it or a run it retries was busy, marked taken, so they come before any newer comment.
 * @param open The page's transaction.
 * @param parent The run, resting.
 * @param feed The newer comment's feed.
 * @returns The revision, holding the kept comments, oldest first.
 */
async function firstKept(
  open: DatabaseTransaction,
  parent: Revisable,
  feed: CommentFeed,
): Promise<Revision> {
  const kept = await claimed(open, await keptFor(open, runId.parse(parent.id)));
  const items = kept.map((entry) => entry.item);
  return { parent, feed, comments: kept.map(heldComment), items, slot: 0 };
}

/**
 * Acts on one new comment: a request to take the card adopts it; a team member's comment answers the open question of the run it is about, joins the page's revision of a revisable run, or picks back up the card Edgar filed for a run that ended without a merged change; otherwise a comment that mentions Edgar starts an answer run.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param kept The stored comment.
 * @param page The page's revisions and retries so far, by run, this comment's outcome slot, and the comments each card's item carries into the run it started.
 * @param options The workflows, release, budget and deadline.
 * @returns stored when no run took it or it waits for its run, started, or signalled.
 */
async function act(
  open: DatabaseTransaction,
  feed: CommentFeed,
  kept: Kept,
  page: Page,
  options: CommentOptions,
): Promise<'stored' | 'started' | 'signalled'> {
  const { comment, trust, item } = kept;
  if (comment.adopt === true) return adopt(open, feed, kept, options);
  const joined = trust === 'team' ? await joinRun(open, feed, kept, page, options) : undefined;
  if (joined !== undefined) return joined;
  const workflow = workflowFor(options, 'answer');
  if (workflow === undefined || !mentioned(comment.body, feed.settings.mentions ?? defaultMentions))
    return 'stored';
  if (carried(page, comment)) return 'stored';
  if (!(await speaksFor(open, feed, comment.on, options))) return 'stored';
  const run = answerRun(await cardHome(open, feed, comment.on), comment, trust, workflow, options);
  const created = await createRun(open, {
    ...run,
    requestedBy: await askerOf(open, feed, comment, options),
  });
  await link(open, [item], created.runId);
  return created.created ? 'started' : 'stored';
}
