import {
  err,
  feedPosition,
  ok,
  savedPosition,
  untrusted,
  upstreamId,
  type FeedComment,
  type FeedPosition,
  type Feeder,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, type Call } from '../client/mapping';
import { assigneesOf } from './assignees';
import { readCard } from './card';
import { itemsOf } from './items';
import { issueFields, Issue, linearHost, Viewer, type LinearFeedContext } from './shapes';
import { addressesOthers, mentionsEdgar } from './mentions';
import { asksForWork } from './work';

/** How far back each sweep re-reads, so an item saved just before the last sweep ended is not missed. */
export const overlapMilliseconds = 120_000;

/** The issues asked for in one page. */
export const pageSize = 50;

const feedQuery = `query Feed($filter: IssueFilter!, $first: Int!, $after: String, $comments: CommentFilter!, $commentsAfter: String) {
  viewer { id displayName }
  issues(filter: $filter, orderBy: updatedAt, first: $first, after: $after) {
    nodes {${issueFields}
    }
    pageInfo { hasNextPage endCursor }
  }
  comments(filter: $comments, orderBy: updatedAt, first: $first, after: $commentsAfter) {
    nodes {
      id
      body
      url
      createdAt
      updatedAt
      user { id email }
      botActor { id }
      parent { body user { id } }
      issue { id url assignee { id } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const Sweep = z.strictObject({
  updatedAfter: z.iso.datetime().nullable(),
  newest: z.iso.datetime().nullable(),
  after: z.string().min(1).max(512).nullable(),
});

const Position = Sweep.extend({
  comments: Sweep.optional(),
  watched: z.string().max(64).optional(),
});

type Sweep = z.output<typeof Sweep>;

type Position = z.output<typeof Position>;

const start: Position = { updatedAfter: null, newest: null, after: null };

const PageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(512).nullable() });

const Comment = z.object({
  id: z.string().min(1).max(100),
  body: z.string().max(1_048_576),
  url: z.url().max(2048),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  user: z.object({ id: z.string().min(1).max(100), email: z.string().max(320) }).nullable(),
  botActor: z
    .object({ id: z.string().min(1).max(100) })
    .nullable()
    .optional(),
  parent: z
    .object({
      body: z.string().max(1_048_576),
      user: z.object({ id: z.string().min(1).max(100) }).nullable(),
    })
    .nullable()
    .optional(),
  issue: z
    .object({
      id: z.string().min(1).max(100),
      url: z.url().max(2048),
      assignee: z
        .object({ id: z.string().min(1).max(100) })
        .nullable()
        .optional(),
    })
    .nullable(),
});

type Comment = z.output<typeof Comment>;

const Answer = z.object({
  viewer: Viewer,
  issues: z.object({ nodes: z.array(Issue).max(pageSize), pageInfo: PageInfo }),
  comments: z.object({ nodes: z.array(Comment).max(pageSize), pageInfo: PageInfo }).optional(),
});

const call: Call = { operation: 'issues.list', target: undefined, read: true };

/**
 * Widens an issue filter to the cards EDGAR runs still work on or wait on, by id, so their assignee or labels never hide them; with none it is the filter as it was. A branch of several conditions is spelled as an explicit `and`: Linear matched more than the conditions together when they sat side by side in an `or` branch, such as cards of the team assigned to another person.
 * @param filter The mount's issue filter.
 * @param watched The cards' ids.
 * @returns The filter.
 */
function orWatched(
  filter: Record<string, unknown>,
  watched: readonly string[],
): Record<string, unknown> {
  if (watched.length === 0) return filter;
  const conditions = Object.entries(filter).map(([field, condition]) => ({ [field]: condition }));
  const mount = conditions.length > 1 ? { and: conditions } : filter;
  return { or: [mount, { id: { in: watched } }] };
}

/**
 * Builds the GraphQL comment filter: comments on issues of the configured teams and label, and on the cards EDGAR runs still work on or wait on, changed after a time; whoever is assigned, so a request to take an unassigned card is read too.
 * @param options The feeder options.
 * @param updatedAfter The lower bound of the comment sweep, if any.
 * @param watched The ids of the cards EDGAR runs still work on or wait on.
 * @returns The filter.
 */
function commentFilterOf(
  options: LinearFeedContext['options'],
  updatedAfter: string | null,
  watched: readonly string[],
): Record<string, unknown> {
  return {
    issue: orWatched(filterOf({ ...options, assigned: undefined }, null), watched),
    ...(updatedAfter === null ? {} : { updatedAt: { gt: updatedAfter } }),
  };
}

/**
 * Tells the thread a comment replies in: Edgar's when the API key's user wrote its first comment or that comment mentions the user, with the first comment's text. A comment that starts a thread or mentions the user itself has none, and so has a reply whose thread cannot be told, because Linear names no handle for the user.
 * @param comment The comment.
 * @param viewer The API key's user.
 * @returns The thread, or undefined.
 */
function threadOf(comment: Comment, viewer: Viewer): FeedComment['thread'] {
  const parent = comment.parent;
  if (parent === null || parent === undefined || mentionsEdgar(comment.body, viewer))
    return undefined;
  const startedByEdgar = parent.user?.id === viewer.id || mentionsEdgar(parent.body, viewer);
  if (!startedByEdgar && viewer.displayName === undefined) return undefined;
  return { startedByEdgar, firstComment: untrusted(parent.body) };
}

/**
 * Maps one Linear comment to a feed comment, with its text untrusted and its links rebuilt on linear.app, the thread it replies in, and whether it opens by addressing another person; a comment on no issue, or by the API key's own user, is left out. On a mount that takes only the cards assigned to the API key's user, a comment on another card is kept only when an EDGAR run still works on or waits on that card, or when it asks that user for work, flagged to adopt the card.
 * @param comment The comment.
 * @param viewer The API key's user.
 * @param assigned Whether the mount takes only the cards assigned to that user.
 * @param watched The ids of the cards EDGAR runs still work on or wait on.
 * @returns The feed comment, or undefined.
 */
function toComment(
  comment: Comment,
  viewer: Viewer,
  assigned: boolean,
  watched: ReadonlySet<string>,
): FeedComment | undefined {
  if (comment.issue === null || comment.user?.id === viewer.id) return undefined;
  const mine = comment.issue.assignee?.id === viewer.id || watched.has(comment.issue.id);
  const adopt = assigned && !mine && asksForWork(comment.body, viewer);
  if (assigned && !mine && !adopt) return undefined;
  const thread = threadOf(comment, viewer);
  const others = addressesOthers(comment.body, viewer);
  return {
    ...(adopt ? { adopt: true } : {}),
    ...(thread === undefined ? {} : { thread }),
    ...(others === undefined ? {} : { addressesOthers: others }),
    commentId: comment.id,
    on: upstreamId.parse(comment.issue.id),
    onUrl: new URL(new URL(comment.issue.url).pathname, linearHost).href,
    author: {
      id: comment.user?.id ?? comment.botActor?.id ?? 'unknown',
      email: comment.user?.email,
    },
    body: untrusted(comment.body),
    url: new URL(new URL(comment.url).pathname + new URL(comment.url).hash, linearHost).href,
    createdAt: comment.createdAt,
    source: 'card',
  };
}

/**
 * Builds the GraphQL issue filter of the configured teams, label and assignee, after a time.
 * @param options The feeder options.
 * @param updatedAfter The lower bound of this sweep, if any.
 * @returns The filter.
 */
function filterOf(
  options: LinearFeedContext['options'],
  updatedAfter: string | null,
): Record<string, unknown> {
  return {
    ...(options.teams === undefined ? {} : { team: { key: { in: options.teams } } }),
    ...(options.label === undefined ? {} : { labels: { some: { name: { eq: options.label } } } }),
    ...(options.assigned === 'me' ? { assignee: { isMe: { eq: true } } } : {}),
    ...(updatedAfter === null ? {} : { updatedAt: { gt: updatedAfter } }),
  };
}

/**
 * Moves the position after one page: the next page of the sweep under the same lower bound, however many ticks it spans, or, once Linear has no next page, a new sweep that re-covers the overlap.
 * @param at Where this page started.
 * @param stamps The `updatedAt` of every item on the page.
 * @param info The page info; a cursor seen before ends the sweep.
 * @returns The next position and whether the sweep is done.
 */
function advance(
  at: Sweep,
  stamps: readonly string[],
  info: z.output<typeof PageInfo>,
): { readonly next: Sweep; readonly complete: boolean } {
  const newest = stamps.reduce<string | null>(
    (top, stamp) => (top === null || Date.parse(stamp) > Date.parse(top) ? stamp : top),
    at.newest,
  );
  const cursor = info.endCursor;
  if (info.hasNextPage && cursor !== null && cursor !== at.after) {
    return { next: { ...at, newest, after: cursor }, complete: false };
  }
  const updatedAfter =
    newest === null
      ? at.updatedAfter
      : new Date(Date.parse(newest) - overlapMilliseconds).toISOString();
  return { next: { updatedAfter, newest: null, after: null }, complete: true };
}

/**
 * Builds the feed query's variables: the mount's issues and the cards EDGAR runs still work on or wait on, after the issue sweep's lower bound, one page from its cursor, and the comments on them after the comment sweep's.
 * @param options The feeder options.
 * @param at Where the issue sweep is.
 * @param comments Where the comment sweep is.
 * @param watched The ids of the cards EDGAR runs still work on or wait on.
 * @returns The variables.
 */
function variablesOf(
  options: LinearFeedContext['options'],
  at: Sweep,
  comments: Sweep,
  watched: readonly string[],
): Record<string, unknown> {
  return {
    filter: {
      ...orWatched(filterOf(options, null), watched),
      ...(at.updatedAfter === null ? {} : { updatedAt: { gt: at.updatedAfter } }),
    },
    first: pageSize,
    after: at.after,
    comments: commentFilterOf(options, comments.updatedAfter, watched),
    commentsAfter: comments.after,
  };
}

/**
 * Keys the filter a sweep's cursor was read under by the cards it also reads by id.
 * @param watched The ids, sorted.
 * @returns A short digest of them, or undefined when there are none, as a position saved before cards were read by id has.
 */
function watchedKey(watched: readonly string[]): string | undefined {
  if (watched.length === 0) return undefined;
  return createHash('sha256').update(watched.join(',')).digest('hex').slice(0, 32);
}

/**
 * Reads where the issue and comment sweeps are; when the watched cards differ from those the saved cursors were read under, each sweep starts again from its lower bound, since a cursor of one filter can skip cards under another.
 * @param position Where the last page ended.
 * @param watched The ids of the cards EDGAR runs still work on or wait on, sorted.
 * @returns Both sweeps, and the key of the filter they now read under.
 */
function sweepsOf(position: FeedPosition | null, watched: readonly string[]) {
  const saved = savedPosition(Position, position, start);
  const filter = watchedKey(watched);
  const kept = saved.watched === filter;
  const at = kept ? saved : { ...saved, after: null };
  const swept = at.comments ?? { ...start, updatedAfter: at.updatedAfter };
  return { at, comments: kept ? swept : { ...swept, after: null }, filter };
}

/**
 * Keeps the issues of a page the mount feeds on: none assigned to an excluded email, and, on a mount that takes only the cards assigned to the API key's user, only those assigned to that user or one of the cards EDGAR runs still work on or wait on, whatever Linear's own filter answered.
 * @param nodes The issues Linear answered.
 * @param excludes The assignee emails whose issues the mount skips.
 * @param assigned Whether the mount takes only the cards assigned to the API key's user.
 * @param viewer The API key's user.
 * @param watched The ids of the cards EDGAR runs still work on or wait on.
 * @returns The issues the mount feeds on.
 */
function fedIssues(
  nodes: readonly Issue[],
  excludes: readonly string[] | undefined,
  assigned: boolean,
  viewer: Viewer,
  watched: ReadonlySet<string>,
): readonly Issue[] {
  const excluded = new Set((excludes ?? []).map((email) => email.toLowerCase()));
  return nodes.filter(
    (issue) =>
      !excluded.has(issue.assignee?.email.toLowerCase() ?? '') &&
      (!assigned || issue.assignee?.id === viewer.id || watched.has(issue.id)),
  );
}

/**
 * Reads one page of issues with the context of its open ones, and one page of comments on those issues, after the saved position; the cards EDGAR runs still work on or wait on are read by id in the same page, whatever the mount's filters say, so a card handed to a person or without the label is still heard. On a mount that takes only the cards assigned to the API key's user, an issue Linear answers that is neither assigned to that user nor one of those cards is left out, so another person's card never starts a run, whatever Linear's own filter matched. The poll is complete once both sweeps are.
 * @param context The options, the key and the fetcher.
 * @param position Where the last page ended.
 * @param signal Cancels the call.
 * @param watched The ids of the cards EDGAR runs still work on or wait on, sorted, which key the filter the saved cursors were read under.
 * @returns The page, or the classified failure.
 */
async function pollPage(
  context: LinearFeedContext,
  position: FeedPosition | null,
  signal: AbortSignal,
  watched: readonly string[],
): Promise<Result<PollPage, ProviderError>> {
  const { at, comments, filter } = sweepsOf(position, watched);
  const variables = variablesOf(context.options, at, comments, watched);
  const token = context.environment.LINEAR_API_KEY;
  const data = await graphql(
    { ...call, fetch: context.fetch, token, query: feedQuery, variables },
    signal,
  );
  if (!data.ok) return data;
  const answer = Answer.safeParse(data.value);
  if (!answer.success) return err(badAnswer(call, answer.error.issues));
  const { nodes, pageInfo } = answer.data.issues;
  const viewer = answer.data.viewer;
  const assigned = context.options.assigned === 'me';
  const heard = new Set(watched);
  const open = fedIssues(nodes, context.options.excludeAssigneeEmails, assigned, viewer, heard);
  const step = advance(
    at,
    nodes.map((issue) => issue.updatedAt),
    pageInfo,
  );
  const read = answer.data.comments ?? {
    nodes: [],
    pageInfo: { hasNextPage: false, endCursor: null },
  };
  const commented = advance(
    comments,
    read.nodes.map((comment) => comment.updatedAt),
    read.pageInfo,
  );
  const items = await itemsOf(context, open, viewer, signal);
  if (!items.ok) return items;
  return ok({
    items: items.value,
    comments: read.nodes.flatMap((comment) => toComment(comment, viewer, assigned, heard) ?? []),
    next: feedPosition.parse(
      JSON.stringify({ ...step.next, comments: commented.next, watched: filter }),
    ),
    complete: step.complete && commented.complete,
  });
}

/** A card's short key, such as ENG-412, which a run names a card by when another item named it, and which Linear's filter by id does not take. */
const shortKey = /^[A-Z][A-Z0-9]{0,49}-[0-9]{1,9}$/;

/**
 * Builds the Linear feeder: issues of the configured teams carrying the label, or assigned to the API key's user, each open one with its newest comments, attachment links and linked issues, and the comments on them, oldest changes first, one page per poll; it also reads one issue by its link, short key or id. A watched card named by its short key is left out of the read by id, and is read only when the mount's own filter takes it. On a mount that takes only the cards assigned to that user, it also reads who cards are assigned to now, so a card a person took from it is known; on any other mount a card may be a person's from the start, so it reads none.
 * @param context The options, the API key and the host's fetcher.
 * @returns The feeder.
 */
export function linearFeeder(context: LinearFeedContext): Feeder {
  const poll: Feeder['poll'] = (position, signal, watched = []) =>
    pollPage(context, position, signal, [...watched].filter((id) => !shortKey.test(id)).sort());
  const item: Feeder['item'] = (reference, signal) => readCard(context, reference, signal);
  if (context.options.assigned !== 'me') return { poll, item };
  return { poll, item, assignees: (ids, signal) => assigneesOf(context, ids, signal) };
}
