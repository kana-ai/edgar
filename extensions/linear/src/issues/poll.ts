import {
  err,
  feedPosition,
  fromThrowing,
  ok,
  problem,
  untrusted,
  upstreamId,
  type FeedComment,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type Fetcher,
  type PollPage,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, notSent, type Call } from '../client/mapping';
import { errors } from '../error';

/** What the Linear feeder is built from: the mount's options, its API key and the host's fetcher. */
export interface LinearFeedContext {
  readonly options: {
    readonly teams?: readonly string[] | undefined;
    readonly label?: string | undefined;
    readonly assigned?: 'me' | undefined;
    readonly excludeAssigneeEmails?: readonly string[] | undefined;
  };
  readonly environment: { readonly LINEAR_API_KEY: Secret };
  readonly fetch: Fetcher;
}

/** How far back each sweep re-reads, so an item saved just before the last sweep ended is not missed. */
export const overlapMilliseconds = 120_000;

/** The issues asked for in one page. */
export const pageSize = 50;

const linearHost = 'https://linear.app';

const closedTypes: ReadonlySet<string> = new Set(['completed', 'canceled', 'duplicate']);

const feedQuery = `query Feed($filter: IssueFilter!, $first: Int!, $after: String, $comments: CommentFilter!, $commentsAfter: String) {
  viewer { id displayName }
  issues(filter: $filter, orderBy: updatedAt, first: $first, after: $after) {
    nodes {
      id
      title
      description
      url
      updatedAt
      state { type }
      creator { id email }
      assignee { id email }
      labels(first: 50) { nodes { name } }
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

const Position = Sweep.extend({ comments: Sweep.optional() });

type Sweep = z.output<typeof Sweep>;

type Position = z.output<typeof Position>;

const start: Position = { updatedAfter: null, newest: null, after: null };

const Issue = z.object({
  id: z.string().min(1).max(100),
  title: z.string().max(4096),
  description: z.string().max(1_048_576).nullable(),
  url: z.url().max(2048),
  updatedAt: z.iso.datetime(),
  state: z.object({ type: z.string().max(50) }),
  creator: z.object({ id: z.string().min(1).max(100), email: z.string().max(320) }).nullable(),
  assignee: z.object({ id: z.string().min(1).max(100), email: z.string().max(320) }).nullable(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string().max(200) })).max(50) }),
});

type Issue = z.output<typeof Issue>;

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

const Viewer = z.object({
  id: z.string().min(1).max(100),
  displayName: z.string().min(1).max(200).optional(),
});

type Viewer = z.output<typeof Viewer>;

const Answer = z.object({
  viewer: Viewer,
  issues: z.object({ nodes: z.array(Issue).max(pageSize), pageInfo: PageInfo }),
  comments: z.object({ nodes: z.array(Comment).max(pageSize), pageInfo: PageInfo }).optional(),
});

const call: Call = { operation: 'issues.list', target: undefined, read: true };

/**
 * Parses a saved position; `null` starts from the beginning.
 * @param position The saved position.
 * @returns The position, or `error_linear_position_invalid`.
 */
function readPosition(position: FeedPosition | null): Result<Position, ProviderError> {
  if (position === null) return ok(start);
  const json = fromThrowing(
    (): unknown => JSON.parse(position),
    () => undefined,
  );
  const parsed = Position.safeParse(json.ok ? json.value : undefined);
  if (parsed.success) return ok(parsed.data);
  return err(notSent(problem(errors, 'error_linear_position_invalid'), call, parsed.error.issues));
}

/**
 * Builds the GraphQL comment filter: comments on issues of the configured teams and label, changed after a time; whoever is assigned, so a request to take an unassigned card is read too.
 * @param options The feeder options.
 * @param updatedAfter The lower bound of the comment sweep, if any.
 * @returns The filter.
 */
function commentFilterOf(
  options: LinearFeedContext['options'],
  updatedAfter: string | null,
): Record<string, unknown> {
  return {
    issue: filterOf({ ...options, assigned: undefined }, null),
    ...(updatedAfter === null ? {} : { updatedAt: { gt: updatedAfter } }),
  };
}

/** The words that make a mention of Edgar's account a request for work rather than a question. */
const workWords: readonly string[] = [
  'take',
  'pick up',
  'fix',
  'implement',
  'handle',
  'work on',
  'build',
  'change',
  'update',
  'review',
  'address',
  'resolve',
  'refactor',
];

/**
 * Escapes text for a regular expression.
 * @param text The text.
 * @returns The escaped text.
 */
function escaped(text: string): string {
  return text.toLowerCase().replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tells whether a comment mentions the API key's user, as an @handle or a link to its profile, and asks for work with one of the work words.
 * shortcut: a word list, not a classifier; widen the list when people ask in other words.
 * @param body The comment's text.
 * @param viewer The API key's user.
 * @returns True for a request for work.
 */
function asksForWork(body: string, viewer: Viewer): boolean {
  if (viewer.displayName === undefined) return false;
  const lowered = body.toLowerCase();
  const handle = escaped(viewer.displayName);
  const mention = new RegExp(`(^|[^\\w@])@${handle}(?![\\w-])|/profiles/${handle}(?![\\w-])`);
  return (
    mention.test(lowered) &&
    workWords.some((word) => new RegExp(`\\b${escaped(word)}\\b`).test(lowered))
  );
}

/**
 * Maps one Linear comment to a feed comment, with its text untrusted and its links rebuilt on linear.app; a comment on no issue, or by the API key's own user, is left out. On a mount that takes only the cards assigned to the API key's user, a comment on another card is kept only when it asks that user for work, flagged to adopt the card.
 * @param comment The comment.
 * @param viewer The API key's user.
 * @param assigned Whether the mount takes only the cards assigned to that user.
 * @returns The feed comment, or undefined.
 */
function toComment(comment: Comment, viewer: Viewer, assigned: boolean): FeedComment | undefined {
  if (comment.issue === null || comment.user?.id === viewer.id) return undefined;
  const mine = comment.issue.assignee?.id === viewer.id;
  const adopt = assigned && !mine && asksForWork(comment.body, viewer);
  if (assigned && !mine && !adopt) return undefined;
  return {
    ...(adopt ? { adopt: true } : {}),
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
 * Maps one Linear issue to a feed item, with its text untrusted and its link rebuilt on linear.app, flagged when it is assigned to the API key's own user.
 * @param issue The issue.
 * @param viewer The id of the API key's user.
 * @returns The feed item.
 */
function toItem(issue: Issue, viewer: string): FeedItem {
  return {
    ...(issue.assignee?.id === viewer ? { assignedToEdgar: true } : {}),
    upstreamId: upstreamId.parse(issue.id),
    version: issue.updatedAt,
    author: { id: issue.creator?.id ?? 'unknown', email: issue.creator?.email },
    title: untrusted(issue.title),
    body: untrusted(issue.description ?? ''),
    labels: issue.labels.nodes.map((label) => label.name),
    url: new URL(new URL(issue.url).pathname, linearHost).href,
    state: closedTypes.has(issue.state.type) ? 'closed' : 'open',
  };
}

/**
 * Reads one page of issues, and one page of comments on those issues, after the saved position; the poll is complete once both sweeps are.
 * @param context The options, the key and the fetcher.
 * @param position Where the last page ended.
 * @param signal Cancels the call.
 * @returns The page, or the classified failure.
 */
async function pollPage(
  context: LinearFeedContext,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const at = readPosition(position);
  if (!at.ok) return at;
  const comments = at.value.comments ?? { ...start, updatedAfter: at.value.updatedAfter };
  const variables = {
    filter: filterOf(context.options, at.value.updatedAfter),
    first: pageSize,
    after: at.value.after,
    comments: commentFilterOf(context.options, comments.updatedAfter),
    commentsAfter: comments.after,
  };
  const token = context.environment.LINEAR_API_KEY;
  const data = await graphql(
    { ...call, fetch: context.fetch, token, query: feedQuery, variables },
    signal,
  );
  if (!data.ok) return data;
  const answer = Answer.safeParse(data.value);
  if (!answer.success) return err(badAnswer(call, answer.error.issues));
  const { nodes, pageInfo } = answer.data.issues;
  const excluded = new Set(
    (context.options.excludeAssigneeEmails ?? []).map((email) => email.toLowerCase()),
  );
  const kept = nodes.filter((issue) => !excluded.has(issue.assignee?.email.toLowerCase() ?? ''));
  const step = advance(
    at.value,
    nodes.map((issue) => issue.updatedAt),
    pageInfo,
  );
  const read = answer.data.comments ?? {
    nodes: [],
    pageInfo: { hasNextPage: false, endCursor: null },
  };
  const swept = advance(
    comments,
    read.nodes.map((comment) => comment.updatedAt),
    read.pageInfo,
  );
  const viewer = answer.data.viewer;
  const assigned = context.options.assigned === 'me';
  return ok({
    items: kept.map((issue) => toItem(issue, viewer.id)),
    comments: read.nodes.flatMap((comment) => toComment(comment, viewer, assigned) ?? []),
    next: feedPosition.parse(JSON.stringify({ ...step.next, comments: swept.next })),
    complete: step.complete && swept.complete,
  });
}

/**
 * Builds the Linear feeder: issues of the configured teams carrying the label, or assigned to the API key's user, and the comments on them, oldest changes first, one page per poll.
 * @param context The options, the API key and the host's fetcher.
 * @returns The feeder.
 */
export function linearFeeder(context: LinearFeedContext): Feeder {
  return { poll: (position, signal) => pollPage(context, position, signal) };
}
