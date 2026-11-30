import {
  fence,
  runId,
  untrusted,
  type FeedComment,
  type MicroUsd,
  type ProjectId,
  type RunId,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { owe } from '../delivery/owe';
import type { Workflow, WorkflowTrigger } from '../steps/define';
import { createRun, type NewRun } from '../store/runs';
import { pullSignal, sendSignal } from '../store/signals';
import { startedBy } from './family';
import { leadOf, ownerOf, type ProjectFeed, type Routing } from './routes';
import type { FeedSettings } from './sync';
import { commentIntake, type TrustRules } from './trust';

/** What makes a comment a question for Edgar when its feed names nothing else. */
export const defaultMentions: readonly string[] = ['@edgar'];

/** The feed a comment came from, as the poll tick claimed it, and the mount it was read from when that is not the feed's own: the forge that holds a watched pull request, so a reply goes back there. */
export interface CommentFeed {
  readonly feed_id: string;
  readonly project_id: ProjectId;
  readonly extension: string;
  readonly mount?: string;
  readonly name: string;
  readonly slug: string;
  readonly kind: string;
  readonly created_at: Date;
  readonly settings: FeedSettings;
}

/** What a comment's runs get: the workflows this release runs, who is on the team, the release, the budget, the deadline, and the routing of each mount several projects share. */
export interface CommentOptions {
  readonly workflows: readonly Workflow[];
  readonly access: Omit<TrustRules, 'project' | 'kind' | 'teamIncidents'>;
  readonly release: string;
  readonly budget: MicroUsd;
  readonly deadlineSeconds: number;
  readonly routes?: ReadonlyMap<string, Routing> | undefined;
}

/** What an assignee write asks a tracker for: the card assigned to Edgar's own account. */
const adoptDesired = 'self';

/** A run a comment may revise: ready to merge or parked after its draft, with the pull request it opened, and its card's short key when its feeder gave one. */
interface Revisable {
  readonly id: string;
  readonly title: string;
  readonly ticket: string | null;
  readonly key: string | null;
}

const nul = String.fromCodePoint(0);

/**
 * Cuts text to a byte budget at a UTF-8 boundary, so a stored row never breaks its size check.
 * @param text The text.
 * @param max The budget in bytes.
 * @returns The text, or its longest head that fits.
 */
export function clipBytes(text: string, max: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= max) return text;
  let end = max;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

/**
 * Removes the NUL character, which Postgres refuses in text and jsonb.
 * @param text The text.
 * @returns The text without it.
 */
export function clean(text: string): string {
  return text.replaceAll(nul, '');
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
 * Finds the run a comment can revise: in the feed's project, waiting for its pull request to merge or parked, holding a step output with the pull request it opened, and either started from the card the comment is on or owning the pull request it is on; revise and answer runs never count.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param comment The comment.
 * @param triggered The workflows a comment starts, whose runs never count.
 * @returns The newest such run, or undefined.
 */
async function revisableRun(
  open: DatabaseTransaction,
  feed: CommentFeed,
  comment: FeedComment,
  triggered: readonly string[],
): Promise<Revisable | undefined> {
  const pull = sql<string>`steps.output->'pull'->>'url'`;
  const row = await open
    .selectFrom('runs')
    .innerJoin('steps', 'steps.run_id', 'runs.id')
    .select(['runs.id', 'runs.title', 'runs.ticket'])
    .select(sql<string | null>`runs.input->'item'->>'key'`.as('key'))
    .where('runs.project_id', '=', feed.project_id)
    .$if(triggered.length > 0, (query) => query.where('runs.workflow', 'not in', triggered))
    .where(pull, 'is not', null)
    .where((where) =>
      where.or([
        where.and([
          where('runs.status', '=', 'waiting'),
          where('runs.wait_signal', '=', pullSignal),
        ]),
        where('runs.status', '=', 'parked'),
      ]),
    )
    .where((where) =>
      where.or([
        where.and([
          where('runs.ticket', '=', comment.on),
          startedBy('runs.trigger_key', `${feed.extension}:${comment.on}`),
        ]),
        where(pull, '=', comment.onUrl),
      ]),
    )
    .orderBy('runs.created_at', 'desc')
    .orderBy('steps.seq', 'desc')
    .executeTakeFirst();
  return row;
}

/** The answers a question offers, as its row keeps them. */
const QuestionOptions = z.array(z.object({ optionId: z.string(), label: z.string() }));

/** A run waiting on a person's answer, with the signal its wait takes, the step that asks, which is the question's id, and the answers it offers; none means any text answers it. */
interface Asking {
  readonly id: string;
  readonly signal: string;
  readonly questionId: string;
  readonly options: z.infer<typeof QuestionOptions>;
}

/**
 * Folds a name for matching: lower case, an underscore read as a space, and every mark other than letters and digits dropped.
 * @param text The text.
 * @returns The folded words.
 */
function folded(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('_', ' ')
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The longest instruction a person wait takes beside or instead of an answer. */
const longestInstruction = 4000;

/**
 * Reads a reply to a question with answers as the web app sends an answer, dropping the lines it quotes: when its first line names one of the answers by its label or its id, with any @handle, case and marks aside, that answer, with the lines after it as the person's instruction; otherwise the whole reply as an instruction, which the waiting step takes or refuses.
 * @param body The reply's text.
 * @param options The answers the question offers.
 * @returns The answer and instruction, or undefined for a reply that only quotes.
 */
export function replyAnswer(
  body: string,
  options: z.infer<typeof QuestionOptions>,
): { readonly answer?: string; readonly text?: string } | undefined {
  const lines = body.split('\n').filter((line) => !line.trim().startsWith('>'));
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first === -1) return undefined;
  const words = folded((lines[first] ?? '').replaceAll(/(^|\s)@[\w.-]+/g, ' '));
  const picked = options.find((option) =>
    [option.label, option.optionId].some((name) => folded(name) === words),
  );
  const rest = lines
    .slice(picked === undefined ? first : first + 1)
    .join('\n')
    .trim()
    .slice(0, longestInstruction);
  if (picked === undefined) return { text: rest };
  return rest === '' ? { answer: picked.optionId } : { answer: picked.optionId, text: rest };
}

/**
 * Finds the run whose open question a comment answers, with the answers that question offers: in the feed's project, waiting on a person, and either about the card the comment is on (started from it, or a revise run of this feed whose card it is) or owning the pull request it is on.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param comment The comment.
 * @returns The newest such run, or undefined.
 */
async function askingRun(
  open: DatabaseTransaction,
  feed: CommentFeed,
  comment: FeedComment,
): Promise<Asking | undefined> {
  const row = await open
    .selectFrom('runs')
    .innerJoin('steps', 'steps.run_id', 'runs.id')
    .leftJoin('questions', (join) =>
      join
        .onRef('questions.run_id', '=', 'runs.id')
        .onRef('questions.wait_step', '=', 'steps.name'),
    )
    .select(['runs.id', 'runs.wait_signal', 'steps.id as questionId', 'questions.options'])
    .where('runs.project_id', '=', feed.project_id)
    .where('runs.status', '=', 'waiting')
    .where('runs.waiting_on', '=', 'person')
    .where('steps.status', 'in', ['waiting', 'running'])
    .where((where) =>
      where.or([
        where.and([
          where('runs.ticket', '=', comment.on),
          where.or([
            startedBy('runs.trigger_key', `${feed.extension}:${comment.on}`),
            sql<boolean>`runs.settings->>'feed' = ${feed.name}`,
          ]),
        ]),
        sql<boolean>`exists (select 1 from steps p where p.run_id = runs.id and p.output->'pull'->>'url' = ${comment.onUrl})`,
      ]),
    )
    .orderBy('runs.created_at', 'desc')
    .orderBy('steps.seq', 'desc')
    .orderBy('questions.asked_at', 'desc')
    .executeTakeFirst();
  const options = QuestionOptions.safeParse(row?.options ?? []);
  return row === undefined || row.wait_signal === null || !options.success
    ? undefined
    : { id: row.id, signal: row.wait_signal, questionId: row.questionId, options: options.data };
}

/**
 * Answers a run's open question with a team member's comment: a signal on its wait signal under the same dedupe key the web app's answer uses, so the first answer from anywhere wins and a later one changes nothing. A question with answers takes the reply as the web app sends an answer, `{answer, text}`, `{answer}` or `{text}`, and the waiting step refuses one it cannot read, which frees the key for the next reply; a question with none takes the comment.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param asking The waiting run.
 * @param comment The comment.
 * @param options The release.
 * @returns The run, signalled, or undefined for a reply that only quotes.
 */
async function answerQuestion(
  open: DatabaseTransaction,
  feed: CommentFeed,
  asking: Asking,
  comment: FeedComment,
  options: CommentOptions,
): Promise<RunId | undefined> {
  const id = runId.parse(asking.id);
  const answer =
    asking.options.length === 0 ? undefined : replyAnswer(comment.body, asking.options);
  if (asking.options.length > 0 && answer === undefined) return undefined;
  const sent = await sendSignal(open, {
    runId: id,
    name: asking.signal,
    dedupeKey: `question:${asking.questionId}`,
    payload:
      answer === undefined
        ? threadInput(feed, comment, 'team', { questionId: asking.questionId, runId: asking.id })
        : answer,
    sender: { kind: 'feeder', id: feed.name },
    release: options.release,
    ...(comment.author.email === undefined
      ? {}
      : { answeredBy: comment.author.email, answer: comment.body }),
  });
  if (!sent.ok) throw new Error(`run ${id} vanished inside the transaction that read it`);
  return id;
}

/**
 * Fences a comment's text as untrusted, headed with its id and what it was posted on.
 * @param comment The comment, its text cleaned and clipped.
 * @returns The fenced text.
 */
function fenced(comment: FeedComment): string {
  return fence(comment.body, `comment ${comment.commentId} on ${comment.on}`);
}

/**
 * The comment as card.revise and card.answer read it (D117): its id, author, fenced text, where it was written and the thread it sits in, and the question or run it is about, when there is one.
 * @param feed The comment's feed, whose mount the reply goes to.
 * @param comment The comment, its text cleaned and clipped.
 * @param trust Whether its author is on the team.
 * @param about The waiting question's id and the run, when known.
 * @returns The JSON a run's input or signal carries.
 */
function threadInput(
  feed: CommentFeed,
  comment: FeedComment,
  trust: 'team' | 'outside',
  about: { readonly questionId?: string; readonly runId?: string } = {},
) {
  const id = clipBytes(clean(comment.author.id), 300) || 'unknown';
  const email = comment.author.email === undefined ? undefined : clean(comment.author.email);
  return {
    trust,
    commentId: comment.commentId,
    author: email === undefined ? { id } : { id, email },
    body: fenced(comment),
    source: comment.source,
    item: { mount: feed.mount ?? feed.extension, upstreamId: comment.on, url: comment.onUrl },
    ...about,
  };
}

/**
 * The fields every run a comment starts shares.
 * @param feed The comment's feed.
 * @param options The release, budget and deadline.
 * @returns The fields.
 */
function baseRun(feed: CommentFeed, options: CommentOptions) {
  return {
    projectId: feed.project_id,
    release: options.release,
    requestedBy: null,
    budget: options.budget,
    deadline: new Date(Date.now() + options.deadlineSeconds * 1000),
    actor: { kind: 'feeder', id: feed.name },
  } as const;
}

/** The comments of one page that revise one run, the feed of the run's project, the feed items that hold them, and the outcome slot of the newest. */
interface Revision {
  readonly parent: Revisable;
  readonly feed: CommentFeed;
  readonly comments: FeedComment[];
  readonly items: string[];
  slot: number;
}

/**
 * The revise run a page's comments on one run start: one run keyed on the newest comment's id, whose text lists every comment of the page in order, and whose item keeps the revised run's card key, so the run list names the card.
 * @param workflow The revise workflow.
 * @param revision The run revised, its project's feed and its comments.
 * @param options The release, budget and deadline.
 * @returns The new run, or undefined for a revision with no comment.
 */
function reviseRun(
  workflow: Workflow,
  revision: Revision,
  options: CommentOptions,
): NewRun | undefined {
  const { feed } = revision;
  const ordered = [...revision.comments].sort(
    (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
  );
  const newest = ordered.at(-1);
  if (newest === undefined) return undefined;
  const thread = threadInput(feed, newest, 'team', { runId: revision.parent.id });
  const { key } = revision.parent;
  return {
    ...baseRun(feed, options),
    workflow,
    triggerKey: `revise:${newest.commentId}`,
    title: clipBytes(`Revise: ${revision.parent.title}`, 4096),
    ticket: revision.parent.ticket,
    settings: { mode: 'feeder_team', feed: feed.name, tracker: feed.settings.tracker },
    input: {
      ...thread,
      item: key === null ? thread.item : { ...thread.item, key },
      body: ordered.map(fenced).join('\n\n'),
    },
  };
}

/**
 * The answer run a comment that mentions Edgar starts, once per comment id.
 * @param feed The comment's feed.
 * @param comment The comment.
 * @param trust Whether its author is on the team; an outside author gets the read-only mode.
 * @param workflow The answer workflow.
 * @param options The release, budget and deadline.
 * @returns The new run.
 */
function answerRun(
  feed: CommentFeed,
  comment: FeedComment,
  trust: 'team' | 'outside',
  workflow: Workflow,
  options: CommentOptions,
): NewRun {
  return {
    ...baseRun(feed, options),
    workflow,
    triggerKey: `answer:${comment.commentId}`,
    title: clipBytes(`Question on ${comment.on}`, 4096),
    ticket: comment.on,
    settings: {
      mode: trust === 'team' ? 'feeder_team' : 'feeder_outside',
      feed: feed.name,
      tracker: feed.settings.tracker,
    },
    input: threadInput(feed, comment, trust),
  };
}

/** A comment stored for the first time, cleaned and clipped, with its trust and its feed item. */
interface Kept {
  readonly comment: FeedComment;
  readonly trust: 'team' | 'outside';
  readonly item: string;
}

/**
 * Stores one comment once per comment id; Edgar's own comments and ones whose id cannot be stored are skipped.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param raw The comment as the feeder read it.
 * @param options The trust rules.
 * @returns The stored comment, or undefined when it was skipped or stored before.
 */
async function keep(
  open: DatabaseTransaction,
  feed: CommentFeed,
  raw: FeedComment,
  options: CommentOptions,
): Promise<Kept | undefined> {
  const trust = commentIntake(raw, { ...options.access, project: feed.slug, kind: feed.kind });
  const id = Array.from(raw.commentId).length;
  if (trust === 'dropped' || id < 1 || id > 290 || raw.commentId.includes(nul)) return undefined;
  const comment = { ...raw, body: untrusted(clipBytes(clean(raw.body), 65_536)) };
  const inserted = await open
    .insertInto('feed_items')
    .values({
      feed_id: feed.feed_id,
      upstream_id: `comment:${comment.commentId}`,
      upstream_version: 'comment',
      author_id: clipBytes(clean(comment.author.id), 300) || 'unknown',
      trust,
      title: clipBytes(clean(`Comment on ${comment.on}`), 4096),
      body: comment.body,
    })
    .onConflict((conflict) =>
      conflict.columns(['feed_id', 'upstream_id', 'upstream_version']).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  return inserted === undefined ? undefined : { comment, trust, item: inserted.id };
}

/**
 * Links feed items to the run they started or signalled.
 * @param open The page's transaction.
 * @param items The feed items.
 * @param run The run.
 * @returns Nothing.
 */
async function link(
  open: DatabaseTransaction,
  items: readonly string[],
  run: RunId,
): Promise<void> {
  await open.updateTable('feed_items').set({ run_id: run }).where('id', 'in', items).execute();
}

/**
 * Stores a page's comments once per comment id under the polled feed, then acts on each in every project that reads the mount, with that project's feed, as long as it was written after that feed was created, each run keyed on a comment id: a team member's comment on a run waiting on a person answers its question; the page's team comments on a run ready to merge or parked after its draft start one revise run keyed on the newest of them, listing them all; otherwise a comment that mentions Edgar starts an answer run; a team member's request to take a card adopts it. On a mount several projects share, a comment acts in one project only. Edgar's own comments and old ones never act, and an outside author never revises or adopts.
 * @param open The page's transaction.
 * @param feed The comments' feed.
 * @param raws The comments as the feeder read them, oldest first.
 * @param options The workflows, trust rules, release, budget and deadline.
 * @param feeds Each project's feed on the mount, by slug; the polled feed alone on a mount one project reads.
 * @returns One outcome per comment: skipped, stored (no run), started, or signalled (a waiting question took it).
 */
export async function storeComments(
  open: DatabaseTransaction,
  feed: CommentFeed,
  raws: readonly FeedComment[],
  options: CommentOptions,
  feeds: ReadonlyMap<string, ProjectFeed>,
): Promise<('skipped' | 'stored' | 'started' | 'signalled')[]> {
  const outcomes: ('skipped' | 'stored' | 'started' | 'signalled')[] = [];
  const revisions = new Map<string, Revision>();
  const speakers = [...feeds.values()].map((found) => ({ ...feed, ...found }));
  for (const raw of raws) {
    const kept = await keep(open, feed, raw, options);
    const page = { revisions, slot: outcomes.length };
    outcomes.push(
      kept === undefined ? 'skipped' : await actEach(open, speakers, kept, page, options),
    );
  }
  const workflow = workflowFor(options, 'revise');
  for (const revision of revisions.values()) {
    const run = workflow === undefined ? undefined : reviseRun(workflow, revision, options);
    if (run === undefined) continue;
    const created = await createRun(open, run);
    await link(open, revision.items, created.runId);
    if (created.created) outcomes[revision.slot] = 'started';
  }
  return outcomes;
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
 * @param page The page's revisions so far, by revised run, and this comment's outcome slot.
 * @param options The workflows, trust rules, release, budget and deadline.
 * @returns stored, started, or signalled.
 */
async function actEach(
  open: DatabaseTransaction,
  speakers: readonly CommentFeed[],
  kept: Kept,
  page: { readonly revisions: Map<string, Revision>; readonly slot: number },
  options: CommentOptions,
): Promise<'stored' | 'started' | 'signalled'> {
  let outcome: 'stored' | 'started' | 'signalled' = 'stored';
  for (const speaker of speakers) {
    if (!(Date.parse(kept.comment.createdAt) > speaker.created_at.getTime())) continue;
    const rules = { ...options.access, project: speaker.slug, kind: speaker.kind };
    const trust = commentIntake(kept.comment, rules);
    if (trust === 'dropped') continue;
    const acted = await act(open, speaker, { ...kept, trust }, page, options);
    if (outcome === 'stored') outcome = acted;
  }
  return outcome;
}

/**
 * Acts on one new comment: a request to take the card adopts it; a team member's comment answers the open question of the run it is about, or joins the page's revision of a revisable run; otherwise a comment that mentions Edgar starts an answer run.
 * @param open The page's transaction.
 * @param feed The comment's feed.
 * @param kept The stored comment.
 * @param page The page's revisions so far, by revised run, and this comment's outcome slot.
 * @param options The workflows, release, budget and deadline.
 * @returns stored when no run took it or it waits for its revision, started, or signalled.
 */
async function act(
  open: DatabaseTransaction,
  feed: CommentFeed,
  kept: Kept,
  page: { readonly revisions: Map<string, Revision>; readonly slot: number },
  options: CommentOptions,
): Promise<'stored' | 'started' | 'signalled'> {
  const { comment, trust, item } = kept;
  if (comment.adopt === true) return adopt(open, feed, kept, options);
  const asking = trust === 'team' ? await askingRun(open, feed, comment) : undefined;
  const answered =
    asking === undefined ? undefined : await answerQuestion(open, feed, asking, comment, options);
  if (answered !== undefined) {
    await link(open, [item], answered);
    return 'signalled';
  }
  const parent =
    trust === 'team' ? await revisableRun(open, feed, comment, triggeredNames(options)) : undefined;
  if (parent !== undefined && workflowFor(options, 'revise') !== undefined) {
    const revision = page.revisions.get(parent.id) ?? {
      parent,
      feed,
      comments: [],
      items: [],
      slot: 0,
    };
    revision.comments.push(comment);
    revision.items.push(item);
    revision.slot = page.slot;
    page.revisions.set(parent.id, revision);
    return 'stored';
  }
  const workflow = workflowFor(options, 'answer');
  if (workflow === undefined || !mentioned(comment.body, feed.settings.mentions ?? defaultMentions))
    return 'stored';
  if (!(await speaksFor(open, feed, comment.on, options))) return 'stored';
  const created = await createRun(open, answerRun(feed, comment, trust, workflow, options));
  await link(open, [item], created.runId);
  return created.created ? 'started' : 'stored';
}
