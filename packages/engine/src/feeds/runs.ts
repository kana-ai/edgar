import { fence, type FeedComment } from '@edgar/core';
import type { Workflow } from '../steps/define';
import type { NewRun } from '../store/runs';
import type { CommentFeed, CommentOptions } from './intake';
import { feedNamed } from './moves';
import type { Ended, Reopening } from './reopen';
import type { Revision } from './revisions';
import { clean, clipBytes, clipUnits, longestInstruction } from './text';

/**
 * Fences a comment's text as untrusted, headed with its id and what it was posted on.
 * @param comment The comment, its text cleaned and clipped.
 * @returns The fenced text.
 */
function fenced(comment: FeedComment): string {
  return fence(comment.body, `comment ${comment.commentId} on ${comment.on}`);
}

/**
 * The comment as card.revise and card.answer read it: its id, author, fenced text, where it was written and the thread it sits in, and the question or run it is about, when there is one.
 * @param feed The comment's feed, whose mount the reply goes to.
 * @param comment The comment, its text cleaned and clipped.
 * @param trust Whether its author is on the team.
 * @param about The waiting question's id and the run, when known.
 * @returns The JSON a run's input or signal carries.
 */
export function threadInput(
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

/**
 * The revise run a page's comments on one run start: one run keyed on the newest comment's id, whose text lists every comment of the page in order, and whose item keeps the revised run's card key, so the run list names the card, and which writes to the card Edgar filed for the revised run, when it filed one.
 * @param workflow The revise workflow.
 * @param revision The run revised, its project's feed and its comments.
 * @param options The release, budget and deadline.
 * @returns The new run, or undefined for a revision with no comment.
 */
export function reviseRun(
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
    settings: {
      mode: 'feeder_team',
      ...feedNamed(feed),
      tracker: feed.settings.tracker,
      ...revision.parent.filed,
    },
    input: {
      ...thread,
      item: key === undefined ? thread.item : { ...thread.item, key },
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
export function answerRun(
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
      ...feedNamed(feed),
      tracker: feed.settings.tracker,
    },
    input: threadInput(feed, comment, trust),
  };
}

/**
 * A retry of a filed card's ended run from its start, with its settings, so it writes to the same filed card.
 * @param ended The ended run, its input already holding the card's text when a person edited the card.
 * @param feed The run's project's feed.
 * @param options The release, budget and deadline.
 * @param start The new run's trigger key and input.
 * @returns The new run.
 */
function restartRun(
  ended: Ended,
  feed: CommentFeed,
  options: CommentOptions,
  start: Pick<NewRun, 'triggerKey' | 'input'>,
): NewRun {
  return {
    ...baseRun(feed, options),
    workflow: ended.workflow,
    title: ended.title,
    ticket: ended.ticket,
    settings: ended.settings,
    ...start,
    retry: { of: ended.id, fromStage: 0 },
  };
}

/**
 * The run a page's team comments on a card Edgar filed start when its run ended without a merged change: a retry of that run from its start, keyed on the newest comment's id, with its settings, so it writes to the same filed card, and with the comments, oldest first and clipped, as its `instruction` when they hold any text, with the time of the newest as its `instructedAt`, in place of any instruction and time the retried run carried, which triage and the plan read as the team's instruction.
 * @param reopening The ended run, its project's feed and the page's comments on its card.
 * @param options The release, budget and deadline.
 * @returns The new run, or undefined for a reopening with no comment.
 */
export function reopenRun(reopening: Reopening, options: CommentOptions): NewRun | undefined {
  const { ended, feed } = reopening;
  const ordered = [...reopening.comments].sort(
    (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
  );
  const newest = ordered.at(-1);
  if (newest === undefined) return undefined;
  const joined = ordered.map((comment) => comment.body.trim()).join('\n\n');
  const said = clipUnits(joined, longestInstruction).trim();
  const kept = Object.entries(ended.input).filter(
    ([key]) => key !== 'instruction' && key !== 'instructedAt',
  );
  const written = Date.parse(newest.createdAt);
  const at = Number.isNaN(written) ? {} : { instructedAt: new Date(written).toISOString() };
  return restartRun(ended, feed, options, {
    triggerKey: `retry:comment:${newest.commentId}`,
    input: { ...Object.fromEntries(kept), ...(said === '' ? {} : { instruction: said, ...at }) },
  });
}

/**
 * The run a person's edit to the title or description of a card Edgar filed starts when its run ended without a merged change: a retry of that run from its start, keyed on the card and the edited version, so one version never starts two, with its settings and its input, whose item already holds the card's text; none when the run it starts from carried that text already.
 * @param ended The ended run, with the version of the card's edit its start did not carry.
 * @param feed The run's project's feed.
 * @param card The filed card's id.
 * @param options The release, budget and deadline.
 * @returns The new run, or undefined when there is no edit to start from.
 */
export function editRun(
  ended: Ended,
  feed: CommentFeed,
  card: string,
  options: CommentOptions,
): NewRun | undefined {
  if (ended.edited === undefined) return undefined;
  const triggerKey = `retry:edit:${card}:${ended.edited}`;
  return restartRun(ended, feed, options, { triggerKey, input: ended.input });
}
