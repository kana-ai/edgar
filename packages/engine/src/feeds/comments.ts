import {
  commentCharacters,
  projectId,
  runId,
  untrusted,
  upstreamId,
  type FeedComment,
  type MemberId,
  type RunId,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { owe } from '../delivery/owe';
import { requesterOf } from '../delivery/people';
import type { Workflow, WorkflowTrigger } from '../steps/define';
import { createRun } from '../store/runs';
import { heldSignal, sendSignal } from '../store/signals';
import { z } from 'zod';
import { sql } from 'kysely';
import { feedSettings } from './sync';
import type { CommentFeed, CommentOptions } from './intake';
import { answerQuestion, askingRun } from './questions';
import { endedRun, type Reopening } from './reopen';
import { revisableById, revisableRun, type Revisable, type Revision } from './revisions';
import { leadOf, ownerOf, type ProjectFeed } from './routes';
import { keep, link, type Kept } from './rows';
import { answerRun, reopenRun, reviseRun } from './runs';
import { commentIntake, teamEmails, type TrustRules } from './trust';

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
 * Stores a page's comments once per comment id under the polled feed, then acts on each in every project that reads the mount, with that project's feed, as long as it was written after that feed was created, each run keyed on a comment id: a team member's comment on a run waiting on a person answers its question; the page's team comments other than talk between people (a reply in a thread a person started without asking Edgar, or a comment that opens by addressing another person, neither mentioning Edgar) on a run ready to merge or parked after its draft, with no revision of it under way, start one revise run keyed on the newest of them, listing them all, and on a busy run are kept for it until it rests in its merge wait, so only one run writes to the branch at a time; the page's team comments on a card Edgar filed for a run that ended without a merged change, while no run of that card moves, start one retry of that run keyed on the newest of them, carrying them all; otherwise a comment that mentions Edgar starts an answer run, unless its card's item carries it into a run the page started, which reads it there; a team member's request to take a card adopts it. Each run a comment starts records as its requester the member its newest comment's author is, by the grants that put them on the team, so what it says back reaches that person. On a mount several projects share, a comment acts in one project only. Edgar's own comments and old ones never act, and an outside author never revises or adopts.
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
  for (const revision of revisions.values())
    if (await startRevision(open, revision, options)) outcomes[revision.slot] = 'started';
  for (const reopening of reopenings.values()) {
    const run = reopenRun(reopening, options);
    if (run === undefined) continue;
    const requestedBy = await askerOf(open, reopening.feed, newest(reopening.comments), options);
    const created = await createRun(open, { ...run, requestedBy });
    await link(open, reopening.items, created.runId);
    if (created.created) outcomes[reopening.slot] = 'started';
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
});

/**
 * Keeps a team member's comment for a run that is busy, as while it runs CI, a CI repair, a catch-up or a revision: one signal on that run per comment, which no step waits on, so the comment is never lost and its revision starts once the run rests.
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
    },
    sender: { kind: 'engine', id: 'comments' },
    release,
  });
  if (!sent.ok)
    throw new Error('a comment could not be kept for its busy run', { cause: sent.error });
  return 'stored';
}

/**
 * Starts the revision of a run that rests in its merge wait from the comments kept while it was busy, once, with no revision of it under way; each comment's feed item links to the revision, so it is taken once.
 * @param open The transaction.
 * @param parent The run, waiting for its pull request's merge.
 * @param options The workflows, trust rules, release, budget, deadline and each mount's extension kind.
 * @returns True when a revision started.
 */
export async function takeHeld(
  open: DatabaseTransaction,
  parent: RunId,
  options: CommentOptions,
): Promise<boolean> {
  const rows = await open
    .selectFrom('signals')
    .innerJoin('feed_items', (join) =>
      join.on(sql`feed_items.id::text`, '=', sql`signals.payload->>'item'`),
    )
    .select(['signals.payload', 'feed_items.body', 'feed_items.feed_id'])
    .where('signals.run_id', '=', parent)
    .where('signals.name', '=', heldSignal)
    .where('feed_items.run_id', 'is', null)
    .orderBy('signals.created_at')
    .execute();
  const comments = rows.flatMap((row) => {
    const parsed = HeldComment.safeParse(row.payload);
    return parsed.success ? [{ ...parsed.data, body: row.body, feed: row.feed_id }] : [];
  });
  const last = comments.at(-1);
  if (last === undefined) return false;
  const revisable = await revisableById(open, parent);
  if (revisable === undefined || !revisable.resting) return false;
  const feed = await heldFeed(open, last.feed, last.mount, options);
  if (feed === undefined) return false;
  const revision: Revision = {
    parent: revisable,
    feed,
    comments: comments.map(heldComment),
    items: comments.map((entry) => entry.item),
    slot: 0,
  };
  return startRevision(open, revision, options);
}

/**
 * Makes a kept comment the comment the intake read again.
 * @param entry The kept comment, with its stored text.
 * @returns The comment.
 */
function heldComment(entry: z.infer<typeof HeldComment> & { readonly body: string }): FeedComment {
  return {
    commentId: entry.commentId,
    on: upstreamId.parse(entry.on),
    onUrl: entry.onUrl,
    author: { id: entry.author.id, email: entry.author.email ?? undefined },
    body: untrusted(entry.body),
    url: entry.url,
    createdAt: entry.createdAt,
    source: entry.source,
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
 * Acts on a team member's comment about a run: it answers the open question of the run it is about, or, unless it is talk between people, joins the page's revision of a revisable run that rests, or is kept for one that is busy, or, on a card Edgar filed for a run that ended without a merged change, joins the page's retry of that run.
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
  const asking = await askingRun(open, feed, comment);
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
    const fresh = { parent, feed, comments: [], items: [], slot: 0 };
    return gather(page.revisions, parent.id, fresh, kept, page.slot);
  }
  const ended = await endedRun(open, feed, comment, { ...options, triggered });
  if (ended === undefined) return undefined;
  return gather(
    page.reopenings,
    ended.id,
    { ended, feed, comments: [], items: [], slot: 0 },
    kept,
    page.slot,
  );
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
  const run = answerRun(feed, comment, trust, workflow, options);
  const created = await createRun(open, {
    ...run,
    requestedBy: await askerOf(open, feed, comment, options),
  });
  await link(open, [item], created.runId);
  return created.created ? 'started' : 'stored';
}
