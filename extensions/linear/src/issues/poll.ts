import {
  askedBy,
  cardContext,
  err,
  feedPosition,
  ok,
  savedPosition,
  untrusted,
  upstreamId,
  type FeedComment,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type Fetcher,
  type PollPage,
  type Priority,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { z } from 'zod';
import { graphql } from '../client/graphql';
import { badAnswer, type Call } from '../client/mapping';
import { assigneesOf } from './assignees';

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

/** Linear's priority numbers that are not normal; 3, and 0 for no priority, read as normal. */
const priorities: ReadonlyMap<number, Priority> = new Map([
  [1, 'urgent'],
  [2, 'high'],
  [4, 'low'],
]);

/** The fields of an issue every read of one asks for. */
const issueFields = `
      id
      identifier
      title
      description
      url
      updatedAt
      state { type }
      priority
      creator { id email name }
      assignee { id email }
      labels(first: 50) { nodes { name } }`;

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
      issue { id url assignee { id } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const contextQuery = `query Context($ids: [ID!]!, $first: Int!) {
  issues(filter: { id: { in: $ids } }, first: $first) {
    nodes {
      id
      comments(first: 50) { nodes { body createdAt user { id email name } } }
      history(last: 50) { nodes { createdAt actor { id email name } toAssignee { id } } }
      attachments(first: 10) { nodes { url } }
      relations(first: 10) { nodes { relatedIssue { url } } }
      inverseRelations(first: 10) { nodes { issue { url } } }
    }
  }
}`;

/** The issues whose context one call reads, so one card with long comments cannot push the answer past its size cap for the rest. */
const contextChunk = 10;

const Linked = z.object({ url: z.url().max(2048) });

const Attachment = z.object({ url: z.string().max(8192) });

const Person = z.object({
  id: z.string().min(1).max(100),
  email: z.string().max(320),
  name: z.string().max(200).optional(),
});

type Person = z.output<typeof Person>;

const ContextAnswer = z.object({
  issues: z.object({
    nodes: z
      .array(
        z.object({
          id: z.string().min(1).max(100),
          comments: z.object({
            nodes: z
              .array(
                z.object({
                  body: z.string().max(1_048_576),
                  createdAt: z.iso.datetime(),
                  user: Person.nullable(),
                }),
              )
              .max(50),
          }),
          history: z.object({
            nodes: z
              .array(
                z.object({
                  createdAt: z.iso.datetime(),
                  actor: Person.nullable(),
                  toAssignee: z.object({ id: z.string().min(1).max(100) }).nullable(),
                }),
              )
              .max(50),
          }),
          attachments: z.object({ nodes: z.array(Attachment).max(10) }),
          relations: z.object({ nodes: z.array(z.object({ relatedIssue: Linked })).max(10) }),
          inverseRelations: z.object({ nodes: z.array(z.object({ issue: Linked })).max(10) }),
        }),
      )
      .max(contextChunk),
  }),
});

type IssueContext = z.output<typeof ContextAnswer>['issues']['nodes'][number];

const contextCall: Call = { operation: 'issues.context', target: undefined, read: true };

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
  identifier: z.string().min(1).max(100).optional(),
  title: z.string().max(4096),
  description: z.string().max(1_048_576).nullable(),
  url: z.url().max(2048),
  updatedAt: z.iso.datetime(),
  state: z.object({ type: z.string().max(50) }),
  priority: z.number().optional(),
  creator: Person.nullable(),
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

const cardQuery = `query Card($filter: IssueFilter!) {
  viewer { id displayName }
  issues(filter: $filter, first: 1) {
    nodes {${issueFields}
    }
  }
}`;

const CardAnswer = z.object({
  viewer: Viewer,
  issues: z.object({ nodes: z.array(Issue).max(1) }),
});

const cardCall: Call = { operation: 'issues.get', target: undefined, read: true };

const issueLink = /^https:\/\/linear\.app\/[^/]+\/issue\/([A-Za-z0-9]{1,50}-[0-9]{1,9})(?:[/?#]|$)/;
const issueKey = /^([A-Za-z0-9]{1,50})-([0-9]{1,9})$/;
const issueUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Builds the issue filter of a card as a person names it: its link on linear.app, its short key such as ENG-412, or its id.
 * @param reference The card's link, key or id.
 * @returns The filter, or undefined when the reference names no Linear issue.
 */
function cardFilterOf(reference: string): Record<string, unknown> | undefined {
  const trimmed = reference.trim();
  const key = issueLink.exec(trimmed)?.[1] ?? trimmed;
  const parts = issueKey.exec(key);
  if (parts !== null)
    return {
      team: { key: { eq: (parts[1] ?? '').toUpperCase() } },
      number: { eq: Number(parts[2]) },
    };
  return issueUuid.test(trimmed) ? { id: { eq: trimmed.toLowerCase() } } : undefined;
}

/**
 * Reads one issue as the feed reads it, with its context, by its link, short key or id, whatever the mount's team, label or assignee filters say.
 * @param context The key and the fetcher.
 * @param reference The card's link, key or id.
 * @param signal Cancels the calls.
 * @returns The feed item, undefined when Linear has no such issue, or the classified failure.
 */
async function readCard(
  context: LinearFeedContext,
  reference: string,
  signal: AbortSignal,
): Promise<Result<FeedItem | undefined, ProviderError>> {
  const filter = cardFilterOf(reference);
  if (filter === undefined) return ok(undefined);
  const data = await graphql(
    {
      ...cardCall,
      fetch: context.fetch,
      token: context.environment.LINEAR_API_KEY,
      query: cardQuery,
      variables: { filter },
    },
    signal,
  );
  if (!data.ok) return data;
  const answer = CardAnswer.safeParse(data.value);
  if (!answer.success) return err(badAnswer(cardCall, answer.error.issues));
  const items = await itemsOf(context, answer.data.issues.nodes, answer.data.viewer, signal);
  return items.ok ? ok(items.value[0]) : items;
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
 * Picks the newest of some dated entries.
 * @param entries The entries.
 * @returns The newest, or undefined when there are none.
 */
function newest<T extends { readonly createdAt: string }>(entries: readonly T[]): T | undefined {
  return entries.reduce<T | undefined>(
    (found, entry) => (found === undefined || entry.createdAt > found.createdAt ? entry : found),
    undefined,
  );
}

/**
 * Names who last handed an issue to the API key's user: whoever assigned it, or, when that user took it itself on a mention, the author of the newest comment that asked it for work.
 * shortcut: reads the newest 50 history entries and the 50 comments the context holds, page further back when a card's hand-over is older.
 * @param read The issue's context.
 * @param viewer The API key's user.
 * @returns The person, or undefined when nobody handed it over.
 */
function handedBy(read: IssueContext, viewer: Viewer): Person | undefined {
  const handover = newest(read.history.nodes.filter((entry) => entry.toAssignee?.id === viewer.id));
  if (handover === undefined) return undefined;
  if (handover.actor !== null && handover.actor.id !== viewer.id) return handover.actor;
  const asks = read.comments.nodes.filter(
    (comment) =>
      comment.user !== null && comment.user.id !== viewer.id && asksForWork(comment.body, viewer),
  );
  return newest(asks)?.user ?? undefined;
}

/**
 * Names whose request an issue is: whoever handed it to the API key's user, else its creator; on an issue that user created, whoever asked in chat, from the line Edgar ended it with; nobody otherwise. A person is named by name, or by address when Linear gives none.
 * @param issue The issue.
 * @param viewer The API key's user.
 * @param read The issue's context, if it was read.
 * @returns The item's requestedBy, or nothing.
 */
function requested(
  issue: Issue,
  viewer: Viewer,
  read: IssueContext | undefined,
): Pick<FeedItem, 'requestedBy'> {
  const creator = issue.creator?.id === viewer.id ? undefined : (issue.creator ?? undefined);
  const person = (read === undefined ? undefined : handedBy(read, viewer)) ?? creator;
  if (person !== undefined) {
    const name = person.name?.trim() ?? '';
    return { requestedBy: { name: name === '' ? person.email : name, email: person.email } };
  }
  const asker = issue.creator === null ? undefined : askedBy(issue.description ?? '');
  return asker === undefined ? {} : { requestedBy: { name: asker, email: asker } };
}

/**
 * Maps one Linear issue to a feed item, with its text untrusted, its short key such as ENG-412, its priority when it is not normal, and its link rebuilt on linear.app, flagged when it is assigned to the API key's own user.
 * @param issue The issue.
 * @param viewer The id of the API key's user.
 * @returns The feed item.
 */
function toItem(issue: Issue, viewer: string): FeedItem {
  const priority = priorities.get(issue.priority ?? 0);
  return {
    ...(issue.assignee?.id === viewer ? { assignedToEdgar: true } : {}),
    upstreamId: upstreamId.parse(issue.id),
    ...(issue.identifier === undefined ? {} : { key: issue.identifier }),
    version: issue.updatedAt,
    author: { id: issue.creator?.id ?? 'unknown', email: issue.creator?.email },
    title: untrusted(issue.title),
    body: untrusted(issue.description ?? ''),
    labels: issue.labels.nodes.map((label) => label.name),
    url: new URL(new URL(issue.url).pathname, linearHost).href,
    state: closedTypes.has(issue.state.type) ? 'closed' : 'open',
    ...(priority === undefined ? {} : { priority }),
  };
}

/**
 * Rebuilds a Linear link on linear.app, as every link the feeder hands on is.
 * @param url The link Linear gave.
 * @returns The link on linear.app.
 */
function onLinear(url: string): string {
  return new URL(new URL(url).pathname, linearHost).href;
}

/**
 * Reads the comments, attachments and linked issues of the open issues of a page, ten issues a call. An answer too big or malformed to read leaves those issues without context rather than stopping the feed; any other failure fails the page.
 * @param context The key and the fetcher.
 * @param issues The page's issues.
 * @param signal Cancels the calls.
 * @returns Each read issue's context by id, or the classified failure.
 */
async function contextsOf(
  context: LinearFeedContext,
  issues: readonly Issue[],
  signal: AbortSignal,
): Promise<Result<ReadonlyMap<string, IssueContext>, ProviderError>> {
  const open = issues
    .filter((issue) => !closedTypes.has(issue.state.type))
    .map((issue) => issue.id);
  const found = new Map<string, IssueContext>();
  for (let start = 0; start < open.length; start += contextChunk) {
    const ids = open.slice(start, start + contextChunk);
    const data = await graphql(
      {
        ...contextCall,
        fetch: context.fetch,
        token: context.environment.LINEAR_API_KEY,
        query: contextQuery,
        variables: { ids, first: ids.length },
      },
      signal,
    );
    if (!data.ok && data.error.code !== 'error_linear_bad_answer') return data;
    const parsed = ContextAnswer.safeParse(data.ok ? data.value : undefined);
    for (const node of parsed.success ? parsed.data.issues.nodes : []) found.set(node.id, node);
  }
  return ok(found);
}

/**
 * Turns an issue's read context into its feed item's comments and links: the newest comments, its attachments' links as they are, and its linked issues' links on linear.app.
 * @param issue The issue.
 * @param read The issue's context, if it was read.
 * @returns The feed item's comments and links.
 */
function contextOf(
  issue: Issue,
  read: IssueContext | undefined,
): Pick<FeedItem, 'comments' | 'links'> {
  if (read === undefined) return {};
  const links = [
    ...read.attachments.nodes.map((attachment) => attachment.url),
    ...read.relations.nodes.map((relation) => onLinear(relation.relatedIssue.url)),
    ...read.inverseRelations.nodes.map((relation) => onLinear(relation.issue.url)),
  ];
  const comments = read.comments.nodes.map((comment) => comment.body);
  return cardContext(issue.description ?? '', comments, links);
}

/**
 * Maps a page's kept issues to feed items, each open one with its context.
 * @param context The key and the fetcher.
 * @param issues The kept issues.
 * @param viewer The API key's user.
 * @param signal Cancels the context calls.
 * @returns The feed items, or the classified failure of a context call.
 */
async function itemsOf(
  context: LinearFeedContext,
  issues: readonly Issue[],
  viewer: Viewer,
  signal: AbortSignal,
): Promise<Result<readonly FeedItem[], ProviderError>> {
  const contexts = await contextsOf(context, issues, signal);
  if (!contexts.ok) return contexts;
  return ok(
    issues.map((issue) => {
      const read = contexts.value.get(issue.id);
      return {
        ...toItem(issue, viewer.id),
        ...requested(issue, viewer, read),
        ...contextOf(issue, read),
      };
    }),
  );
}

/**
 * Reads one page of issues with the context of its open ones, and one page of comments on those issues, after the saved position; the poll is complete once both sweeps are.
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
  const at = savedPosition(Position, position, start);
  const comments = at.comments ?? { ...start, updatedAfter: at.updatedAfter };
  const variables = {
    filter: filterOf(context.options, at.updatedAfter),
    first: pageSize,
    after: at.after,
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
    at,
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
  const items = await itemsOf(context, kept, viewer, signal);
  if (!items.ok) return items;
  return ok({
    items: items.value,
    comments: read.nodes.flatMap((comment) => toComment(comment, viewer, assigned) ?? []),
    next: feedPosition.parse(JSON.stringify({ ...step.next, comments: swept.next })),
    complete: step.complete && swept.complete,
  });
}

/**
 * Builds the Linear feeder: issues of the configured teams carrying the label, or assigned to the API key's user, each open one with its newest comments, attachment links and linked issues, and the comments on them, oldest changes first, one page per poll; it also reads one issue by its link, short key or id. On a mount that takes only the cards assigned to that user, it also reads who cards are assigned to now, so a card a person took from it is known; on any other mount a card may be a person's from the start, so it reads none.
 * @param context The options, the API key and the host's fetcher.
 * @returns The feeder.
 */
export function linearFeeder(context: LinearFeedContext): Feeder {
  const poll: Feeder['poll'] = (position, signal) => pollPage(context, position, signal);
  const item: Feeder['item'] = (reference, signal) => readCard(context, reference, signal);
  if (context.options.assigned !== 'me') return { poll, item };
  return { poll, item, assignees: (ids, signal) => assigneesOf(context, ids, signal) };
}
