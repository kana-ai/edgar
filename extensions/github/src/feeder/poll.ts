import {
  cardContext,
  commentProse,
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
  type TicketOwner,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import { graphql, parsedRest, rest } from '../client/rest';
import { accountPath, credentialOf, type GithubVariables } from '../client/token';
import { readReviews } from './reviews';

/** What the GitHub feeder is built from: the mount's options, its token and the host's fetcher. */
export interface GithubFeedContext {
  readonly options: {
    readonly repos?: readonly string[] | undefined;
    readonly label?: string | undefined;
    readonly upstream?: boolean | undefined;
    readonly accepted_advisories?: readonly string[] | undefined;
    readonly review_label?: string | undefined;
    readonly review_requests?: boolean | undefined;
    readonly review_teams?: readonly string[] | undefined;
    readonly review_mentions?: boolean | undefined;
  };
  readonly environment: GithubVariables;
  readonly fetch: Fetcher;
}

/** A repository as `owner/name`; a name of only dots is refused. */
export const repositoryPattern = /^[A-Za-z0-9-]{1,39}\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

/** The most repositories one feeder polls; with the longest names and ETags its position stays within the engine's 16 KiB bound. */
export const maximumRepositories = 25;

/** The longest ETag kept; a longer one is dropped so the position stays within its bound. */
export const maximumEtag = 100;

/** How far back each sweep re-reads, so an issue saved just before the last sweep ended is not missed. */
export const overlapMilliseconds = 120_000;

/** The issues asked for in one page. */
export const pageSize = 50;

/** The pages one sweep reads at one `since` while every page shares that timestamp; shortcut: past it the sweep steps one second on and skips the rest of a same-second burst over 1,000 issues, raise it if GitHub ever shows one. */
const maximumPages = 20;

/** The comments asked for in one page. */
export const commentPageSize = 100;

const Sweep = z.strictObject({
  repo: z.string().regex(repositoryPattern),
  since: z.iso.datetime().nullable(),
  newest: z.iso.datetime().nullable(),
  page: z.int().min(1).max(maximumPages),
  etag: z.string().min(1).max(maximumEtag).nullable(),
  comments: z.iso.datetime().nullable().optional(),
});

type Sweep = z.output<typeof Sweep>;

const Position = z.strictObject({
  turn: z.int().min(0).max(maximumRepositories),
  repos: z.array(Sweep).max(maximumRepositories),
});

type Position = z.output<typeof Position>;

const Issue = z.object({
  number: z.int().min(1),
  title: z.string().max(4096),
  body: z.string().max(1_048_576).nullable(),
  state: z.string().max(20),
  updated_at: z.iso.datetime(),
  user: z
    .object({
      id: z.int(),
      login: z.string().max(100),
      type: z.string().max(40),
      name: z.string().max(200).nullish(),
      email: z.string().max(320).nullish(),
    })
    .nullable(),
  labels: z.array(z.object({ name: z.string().max(200) })).max(100),
  pull_request: z.object({}).optional(),
  assignees: z
    .array(z.object({ id: z.int(), login: z.string().max(100), type: z.string().max(40) }))
    .max(100)
    .optional(),
});

const Viewer = z.object({ id: z.int(), login: z.string().max(100) });

/** The account the token belongs to, the token's user or the App's bot: its id and its login. */
export type Viewer = z.output<typeof Viewer>;

type Issue = z.output<typeof Issue>;

/** The priorities a label can set, most urgent first; an issue with none of their labels is normal. */
const labelPriorities: readonly Priority[] = ['urgent', 'high', 'low'];

const Page = z.array(Issue).max(pageSize);

const Comment = z.object({
  id: z.int().min(1),
  html_url: z.url().max(2048),
  issue_url: z.string().max(2048),
  body: z.string().max(1_048_576).nullable(),
  user: z.object({ id: z.int(), type: z.string().max(40).optional() }).nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

/** One comment on an issue or pull request as GitHub lists it. */
export type Comment = z.output<typeof Comment>;

/** One page of issue or pull request comments as GitHub lists them. */
export const Comments = z.array(Comment).max(commentPageSize);

/** The issues whose context one call reads, so one issue with long comments cannot push the answer past its size cap for the rest. */
const contextChunk = 10;

const Linked = z.object({ url: z.url().max(2048) }).partial();

const IssueContext = z.object({
  comments: z.object({
    nodes: z.array(z.object({ body: z.string().max(1_048_576) })).max(50),
  }),
  timelineItems: z.object({
    nodes: z
      .array(z.object({ source: Linked.nullable(), subject: Linked.nullable() }).partial())
      .max(25),
  }),
});

type IssueContext = z.output<typeof IssueContext>;

const ContextAnswer = z.object({
  repository: z.record(z.string(), IssueContext.nullable()),
});

/** What every issue's context reads: its newest 50 comments and the issues and pull requests that link to it. */
const contextFragment = `fragment context on Issue {
  comments(last: 50) { nodes { body } }
  timelineItems(last: 25, itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT]) {
    nodes {
      ... on CrossReferencedEvent { source { ... on Issue { url } ... on PullRequest { url } } }
      ... on ConnectedEvent { subject { ... on Issue { url } ... on PullRequest { url } } }
    }
  }
}`;

/**
 * Builds the GraphQL document that reads the context of some issues of one repository, one alias per issue number.
 * @param numbers The issue numbers.
 * @returns The document.
 */
function contextQuery(numbers: readonly number[]): string {
  const issues = numbers.map((number) => `    i${number}: issue(number: ${number}) { ...context }`);
  return [
    'query Context($owner: String!, $name: String!) {',
    '  repository(owner: $owner, name: $name) {',
    ...issues,
    '  }',
    '}',
    contextFragment,
  ].join('\n');
}

/**
 * Reads the comments and linking issues and pull requests of the open issues of a page, ten issues a call. An answer too big or malformed to read leaves those issues without context rather than stopping the feed; any other failure fails the page.
 * @param context The token and the fetcher.
 * @param repo The repository.
 * @param issues The page's issues.
 * @param signal Cancels the calls.
 * @returns Each read issue's context by number, or the classified failure.
 */
async function contextsOf(
  context: GithubFeedContext,
  repo: string,
  issues: readonly Issue[],
  signal: AbortSignal,
): Promise<Result<ReadonlyMap<number, IssueContext>, ProviderError>> {
  const open = issues.filter((issue) => issue.state !== 'closed').map((issue) => issue.number);
  const [owner, name] = repo.split('/');
  const found = new Map<number, IssueContext>();
  for (let start = 0; start < open.length; start += contextChunk) {
    const numbers = open.slice(start, start + contextChunk);
    const data = await graphql(
      {
        operation: 'issues.context',
        target: repo,
        fetch: context.fetch,
        token: credentialOf(context),
        query: contextQuery(numbers),
        variables: { owner, name },
      },
      signal,
    );
    if (!data.ok && data.error.code !== 'error_github_bad_answer') return data;
    const parsed = ContextAnswer.safeParse(data.ok ? data.value : undefined);
    for (const number of numbers) {
      const read = parsed.success ? parsed.data.repository[`i${number}`] : undefined;
      if (read !== undefined && read !== null) found.set(number, read);
    }
  }
  return ok(found);
}

/**
 * Turns an issue's read context into its feed item's comments, newest first, and the links of the issues and pull requests that link to it.
 * @param issue The issue.
 * @param read The issue's context, if it was read.
 * @returns The feed item's comments and links.
 */
function contextOf(
  issue: Issue,
  read: IssueContext | undefined,
): Pick<FeedItem, 'comments' | 'links'> {
  if (read === undefined) return {};
  const comments = read.comments.nodes.map((comment) => comment.body).toReversed();
  const links = read.timelineItems.nodes.flatMap(
    (node) => node.source?.url ?? node.subject?.url ?? [],
  );
  return cardContext(issue.body ?? '', comments, links);
}

/**
 * Builds the issues query of one page of a sweep, oldest change first.
 * @param sweep The repository's sweep.
 * @param label The label issues must carry, if any.
 * @returns The path with its query.
 */
function pathOf(sweep: Sweep, label: string | undefined): string {
  const query = new URLSearchParams({
    state: 'all',
    sort: 'updated',
    direction: 'asc',
    per_page: String(pageSize),
    page: String(sweep.page),
  });
  if (sweep.since !== null) query.set('since', sweep.since);
  if (label !== undefined) query.set('labels', label);
  return `/repos/${sweep.repo}/issues?${query.toString()}`;
}

/**
 * Moves a sweep after one page. A full page moves `since` to its last change and reads page 1 again, so a change between polls cannot shift an issue past the sweep; only while `since` stays put, a page sharing its one timestamp, does it read the next page. A short page ends the sweep: the next one re-covers the overlap and keeps the ETag only for an unchanged query.
 * @param sweep Where this page started.
 * @param issues The page's issues and pull requests; none for a 304.
 * @param etag The answer's ETag.
 * @returns The next sweep and whether this one is done.
 */
function advance(
  sweep: Sweep,
  issues: readonly Issue[],
  etag: string | null,
): { readonly next: Sweep; readonly done: boolean } {
  const newest = issues.reduce<string | null>(
    (top, issue) =>
      top === null || Date.parse(issue.updated_at) > Date.parse(top) ? issue.updated_at : top,
    sweep.newest,
  );
  const last = issues.at(-1)?.updated_at;
  if (issues.length === pageSize && last !== undefined) {
    const stuck = Date.parse(last) === Date.parse(sweep.since ?? '');
    if (!stuck)
      return { next: { ...sweep, since: last, newest, page: 1, etag: null }, done: false };
    if (sweep.page < maximumPages)
      return { next: { ...sweep, newest, page: sweep.page + 1, etag: null }, done: false };
    const after = new Date(Date.parse(last) + 1000).toISOString();
    return { next: { ...sweep, since: after, newest, page: 1, etag: null }, done: false };
  }
  const since =
    newest === null
      ? sweep.since
      : new Date(Date.parse(newest) - overlapMilliseconds).toISOString();
  const fits = etag !== null && etag.length <= maximumEtag;
  const keep = sweep.page === 1 && since === sweep.since && fits ? etag : null;
  return { next: { repo: sweep.repo, since, newest: null, page: 1, etag: keep }, done: true };
}

/**
 * Names whose request an issue is: its author when a person opened it, by the name GitHub gives or else the login, with the address GitHub gives, if any; nobody for a bot, such as Edgar's own App, or an issue with no author.
 * shortcut: an issue the token's own user account opened still names that account, since Edgar opens no GitHub issues itself; leave that account out when it does.
 * @param issue The issue.
 * @returns The item's requestedBy, or nothing.
 */
function requested(issue: Issue): Pick<FeedItem, 'requestedBy'> {
  const user = issue.user;
  if (user === null || user.type !== 'User') return {};
  const name = user.name?.trim() ?? '';
  return { requestedBy: { name: name === '' ? user.login : name, email: user.email ?? undefined } };
}

/**
 * Names the person an issue belongs to: its first assignee who is a person and not the token's own account, by login, else the person who opened it, by the name GitHub gives or else the login; nobody when a bot opened it and no person holds it.
 * @param issue The issue.
 * @param viewer The id of the account the token belongs to, read only when the page has an assigned issue.
 * @returns The item's owner, or nothing.
 */
function ownedBy(issue: Issue, viewer: number | undefined): { readonly owner?: TicketOwner } {
  const assignee = (issue.assignees ?? []).find(
    (each) => each.type === 'User' && each.id !== viewer,
  );
  if (assignee !== undefined) return { owner: { name: assignee.login, role: 'assignee' } };
  const user = issue.user;
  if (user === null || user.type !== 'User') return {};
  const name = user.name?.trim() ?? '';
  return { owner: { name: name === '' ? user.login : name, role: 'creator' } };
}

/**
 * Maps one GitHub issue to a feed item, with its text untrusted, its link built on github.com, and its priority from a label `priority:urgent`, `priority:high` or `priority:low`, the most urgent one when it has several.
 * @param repo The repository.
 * @param issue The issue.
 * @param viewer The id of the account the token belongs to, read only when the page has an assigned issue.
 * @returns The feed item, flagged when it is assigned to that account, naming whose request it is when a person opened it.
 */
function toItem(repo: string, issue: Issue, viewer: number | undefined): FeedItem {
  const assigned =
    viewer !== undefined && (issue.assignees ?? []).some((each) => each.id === viewer);
  const names = new Set(issue.labels.map((label) => label.name.trim().toLowerCase()));
  const priority = labelPriorities.find((each) => names.has(`priority:${each}`));
  return {
    ...(assigned ? { assignedToEdgar: true } : {}),
    upstreamId: upstreamId.parse(`${repo}#${issue.number}`),
    key: `${repo}#${issue.number}`,
    version: issue.updated_at,
    author: { id: issue.user === null ? 'unknown' : String(issue.user.id), email: undefined },
    ...requested(issue),
    ...ownedBy(issue, viewer),
    title: untrusted(issue.title),
    body: untrusted(issue.body ?? ''),
    labels: issue.labels.map((label) => label.name),
    url: `https://github.com/${repo}/issues/${issue.number}`,
    state: issue.state === 'closed' ? 'closed' : 'open',
    ...(priority === undefined ? {} : { priority }),
  };
}

/** A mention on GitHub: an @login, or an @organization/team, never the end of an email address. */
const handleMention = /(?:^|[^\w@])@([a-z\d][a-z\d-]*(?:\/[\w.-]+)?)/g;

/**
 * Lists the accounts and teams a comment's words mention, in lower case, code and quotes aside, the first one only when the words open with it.
 * @param body The comment's text.
 * @returns Whether the words open with a mention, and the handles, without their @.
 */
function handlesIn(body: string | null): { readonly opens: boolean; readonly handles: string[] } {
  const prose = commentProse(body ?? '')
    .trimStart()
    .toLowerCase();
  const handles = [...prose.matchAll(handleMention)].flatMap((match) => match[1] ?? []);
  return { opens: /^@[a-z\d]/.test(prose), handles };
}

/**
 * Tells whether a comment addresses an account or team other than the token's own: its words open with a mention of one and never mention the token's account, its login read without `[bot]`.
 * @param body The comment's text.
 * @param viewer The token's account, when it was read.
 * @returns False for a comment that does not open with a mention, or undefined when it does and the account was not read.
 */
function namesOthers(body: string | null, viewer: Viewer | undefined): boolean | undefined {
  const { opens, handles } = handlesIn(body);
  if (!opens) return false;
  if (viewer === undefined) return undefined;
  const own = viewer.login.toLowerCase().replace(/\[bot\]$/, '');
  return handles[0] !== own && !handles.includes(own);
}

/**
 * Maps one GitHub comment on an issue or pull request to a feed comment, with its text untrusted and whether it mentions someone other than the token's account; `on` names the issue or pull request as the feeder names cards.
 * @param repo The repository.
 * @param comment The comment.
 * @param viewer The token's account, when it was read.
 * @returns The feed comment, or undefined when its issue URL names no number.
 */
export function toComment(
  repo: string,
  comment: Comment,
  viewer?: Viewer,
): FeedComment | undefined {
  const number = /\/issues\/([1-9][0-9]*)$/.exec(comment.issue_url)?.[1];
  if (number === undefined) return undefined;
  const onUrl = comment.html_url.split('#')[0] ?? comment.html_url;
  const others = namesOthers(comment.body, viewer);
  return {
    ...(others === undefined ? {} : { addressesOthers: others }),
    commentId: String(comment.id),
    on: upstreamId.parse(`${repo}#${number}`),
    onUrl,
    author: { id: comment.user === null ? 'unknown' : String(comment.user.id), email: undefined },
    body: untrusted(comment.body ?? ''),
    url: comment.html_url,
    createdAt: comment.created_at,
    source: onUrl.includes('/pull/') ? 'pull' : 'card',
  };
}

/**
 * Reads one page of a repository's issue and pull request comments changed since a time, oldest change first. A full page moves the time to its last change, or one second on when the whole page shares the time it started at (shortcut: a same-second burst over 100 comments loses the rest, raise the page size if GitHub ever shows one); a short page ends the sweep and re-covers the overlap next time.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param since Where the comment sweep stands; null reads from the start.
 * @param signal Cancels the call.
 * @returns The comments as GitHub sends them, where the sweep stands next and whether it is done, or the classified failure.
 */
export async function readComments(
  context: Pick<GithubFeedContext, 'environment' | 'fetch'>,
  repository: string,
  since: string | null,
  signal: AbortSignal,
): Promise<
  Result<
    {
      readonly comments: readonly Comment[];
      readonly since: string | null;
      readonly done: boolean;
    },
    ProviderError
  >
> {
  const call: Call = { operation: 'issues.comments', target: repository, read: true };
  const query = new URLSearchParams({
    sort: 'updated',
    direction: 'asc',
    per_page: String(commentPageSize),
  });
  if (since !== null) query.set('since', since);
  const token = credentialOf(context);
  const path = `/repos/${repository}/issues/comments?${query.toString()}`;
  const page = await parsedRest(
    { ...call, method: 'GET', fetch: context.fetch, token, path, etag: null },
    Comments,
    signal,
  );
  if (!page.ok) return page;
  const comments = page.value;
  const stamps = comments.map((comment) => Date.parse(comment.updated_at));
  const last = comments.at(-1)?.updated_at;
  if (comments.length === commentPageSize && last !== undefined) {
    const stuck = Date.parse(last) === Date.parse(since ?? '');
    const next = stuck ? new Date(Date.parse(last) + 1000).toISOString() : last;
    return ok({ comments, since: next, done: false });
  }
  const newest = stamps.length === 0 ? undefined : Math.max(...stamps);
  const next = newest === undefined ? since : new Date(newest - overlapMilliseconds).toISOString();
  return ok({ comments, since: next, done: true });
}

/**
 * Reads the next page of a repository's comments, and the reviews asking for changes on EDGAR's open pull requests since the same time, once its issue sweep is done, and the token's account when a comment mentions someone, so a comment to another person is told apart; while the issues still page, the comment sweep waits where it stands.
 * @param context The token and the fetcher.
 * @param viewerOf Reads the token's account, once per feeder.
 * @param repo The repository.
 * @param sweep The repository's sweep before this page.
 * @param step The issue sweep after this page.
 * @param signal Cancels the call.
 * @returns The comments, the reviews after them, where the comment sweep stands next and whether it is done, or the classified failure; a first comment sweep starts where the issue sweep re-covers from.
 */
async function commentsAfter(
  context: GithubFeedContext,
  viewerOf: (signal: AbortSignal) => Promise<Result<Viewer, ProviderError>>,
  repo: string,
  sweep: Sweep,
  step: { readonly next: Sweep; readonly done: boolean },
  signal: AbortSignal,
): Promise<
  Result<
    {
      readonly comments: readonly FeedComment[];
      readonly since: string | null;
      readonly done: boolean;
    },
    ProviderError
  >
> {
  if (!step.done) return ok({ comments: [], since: sweep.comments ?? null, done: false });
  const since = sweep.comments ?? step.next.since;
  const read = await readComments(context, repo, since, signal);
  if (!read.ok) return read;
  const reviews = await readReviews(context, repo, since, signal);
  if (!reviews.ok) return reviews;
  const named = read.value.comments.some((comment) => handlesIn(comment.body).opens);
  const viewer = named ? await viewerOf(signal) : undefined;
  if (viewer !== undefined && !viewer.ok) return viewer;
  const comments = read.value.comments.flatMap(
    (comment) => toComment(repo, comment, viewer?.value) ?? [],
  );
  return ok({ ...read.value, comments: [...comments, ...reviews.value] });
}

/**
 * Maps a page's issues to feed items, each open one with its context.
 * @param context The token and the fetcher.
 * @param repo The repository.
 * @param issues The page's issues, pull requests dropped.
 * @param viewer The id of the token's account, when it was read.
 * @param signal Cancels the context calls.
 * @returns The feed items, or the classified failure of a context call.
 */
async function itemsOf(
  context: GithubFeedContext,
  repo: string,
  issues: readonly Issue[],
  viewer: number | undefined,
  signal: AbortSignal,
): Promise<Result<readonly FeedItem[], ProviderError>> {
  const contexts = await contextsOf(context, repo, issues, signal);
  if (!contexts.ok) return contexts;
  return ok(
    issues.map((issue) => ({
      ...toItem(repo, issue, viewer),
      ...contextOf(issue, contexts.value.get(issue.number)),
    })),
  );
}

/**
 * Finds a repository's saved sweep, or starts one.
 * @param position The saved position.
 * @param repo The repository.
 * @returns The sweep.
 */
function sweepOf(position: Position, repo: string): Sweep {
  const saved = position.repos.find((sweep) => sweep.repo === repo);
  return saved ?? { repo, since: null, newest: null, page: 1, etag: null };
}

/**
 * Reads one page of one repository's issues with the context of its open ones, visiting the repositories in turn.
 * @param context The options, the token and the fetcher.
 * @param viewerOf Reads the token's account id, once per feeder.
 * @param position Where the last page ended.
 * @param signal Cancels the call.
 * @returns The page, complete once the last repository's sweep is done, or the classified failure.
 */
async function pollPage(
  context: GithubFeedContext,
  viewerOf: (signal: AbortSignal) => Promise<Result<Viewer, ProviderError>>,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const repos = context.options.repos ?? [];
  const at = savedPosition(Position, position, { turn: 0, repos: [] });
  const turn = at.turn % Math.max(repos.length, 1);
  const repo = repos[turn];
  if (repo === undefined)
    return ok({ items: [], next: feedPosition.parse('{"turn":0,"repos":[]}'), complete: true });
  const sweeps = repos.map((name) => sweepOf(at, name));
  const sweep = sweeps[turn] ?? sweepOf(at, repo);
  const call: Call = { operation: 'issues.list', target: repo, read: true };
  const answer = await rest(
    {
      ...call,
      method: 'GET',
      fetch: context.fetch,
      token: credentialOf(context),
      path: pathOf(sweep, context.options.label),
      etag: sweep.page === 1 ? sweep.etag : null,
    },
    signal,
  );
  if (!answer.ok) return answer;
  const page =
    answer.value.status === 304
      ? { success: true as const, data: [] }
      : Page.safeParse(answer.value.body);
  if (!page.success) return err(badAnswer(call, page.error.issues));
  const step = advance(sweep, page.data, answer.value.etag);
  const issues = page.data.filter((issue) => issue.pull_request === undefined);
  const anyAssigned = issues.some((issue) => (issue.assignees ?? []).length > 0);
  const viewer = anyAssigned ? await viewerOf(signal) : undefined;
  if (viewer !== undefined && !viewer.ok) return viewer;
  const items = await itemsOf(context, repo, issues, viewer?.value.id, signal);
  if (!items.ok) return items;
  const read = await commentsAfter(context, viewerOf, repo, sweep, step, signal);
  if (!read.ok) return read;
  const swept = step.done && read.value.done;
  const complete = swept && turn + 1 === repos.length;
  const kept = { ...step.next, comments: read.value.since };
  const next = {
    turn: complete ? 0 : turn + (swept ? 1 : 0),
    repos: sweeps.map((each, index) => (index === turn ? kept : each)),
  };
  const comments = read.value.comments;
  const resume = feedPosition.parse(JSON.stringify(next));
  return ok({ items: items.value, comments, next: resume, complete });
}

const issueLink =
  /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/issues\/([1-9][0-9]{0,9})(?:[/?#]|$)/;
const issueKey = /^([^#\s/]+\/[^#\s/]+)#([1-9][0-9]{0,9})$/;

/**
 * Reads one issue of the configured repositories as the feed reads it, with its context, by its link on github.com or as owner/name#number; a pull request, an issue of another repository and one GitHub does not have are no card.
 * @param context The repositories, the token and the fetcher.
 * @param viewerOf Reads the token's account id, once per feeder.
 * @param reference The card's link or key.
 * @param signal Cancels the calls.
 * @returns The feed item, undefined when there is no such card, or the classified failure.
 */
async function readCard(
  context: GithubFeedContext,
  viewerOf: (signal: AbortSignal) => Promise<Result<Viewer, ProviderError>>,
  reference: string,
  signal: AbortSignal,
): Promise<Result<FeedItem | undefined, ProviderError>> {
  const trimmed = reference.trim();
  const parts = issueLink.exec(trimmed) ?? issueKey.exec(trimmed);
  const named = parts?.[1]?.toLowerCase();
  const repo = (context.options.repos ?? []).find((each) => each.toLowerCase() === named);
  if (repo === undefined || parts === null) return ok(undefined);
  const call: Call = { operation: 'issues.get', target: repo, read: true };
  const path = `/repos/${repo}/issues/${parts[2] ?? ''}`;
  const token = credentialOf(context);
  const issue = await parsedRest(
    { ...call, method: 'GET', fetch: context.fetch, token, path },
    Issue,
    signal,
  );
  if (!issue.ok) return issue.error.code === 'error_github_not_found' ? ok(undefined) : issue;
  if (issue.value.pull_request !== undefined) return ok(undefined);
  const viewer = (issue.value.assignees ?? []).length > 0 ? await viewerOf(signal) : undefined;
  if (viewer !== undefined && !viewer.ok) return viewer;
  const items = await itemsOf(context, repo, [issue.value], viewer?.value.id, signal);
  return items.ok ? ok(items.value[0]) : items;
}

/**
 * Builds the GitHub feeder: issues of the configured repositories, pull requests dropped, one page per poll, each open issue with its newest comments and the links of the issues and pull requests linking to it; an issue assigned to Edgar's own account, the token's user or the App's bot, is flagged as assigned to Edgar; it also reads one issue of those repositories by its link or key.
 * @param context The options, the token and the host's fetcher.
 * @returns The feeder.
 */
export function githubFeeder(context: GithubFeedContext): Feeder {
  const viewerOf = viewerReader(context);
  return {
    poll: (position, signal) => pollPage(context, viewerOf, position, signal),
    item: (reference, signal) => readCard(context, viewerOf, reference, signal),
  };
}

/**
 * Builds the reader of the account the token belongs to, the token's user or the App's bot, its id and login, which reads it once and keeps it.
 * @param context The token and the fetcher.
 * @returns The reader.
 */
export function viewerReader(
  context: Pick<GithubFeedContext, 'environment' | 'fetch'>,
): (signal: AbortSignal) => Promise<Result<Viewer, ProviderError>> {
  let viewer: Viewer | undefined;
  return async (signal) => {
    if (viewer !== undefined) return ok(viewer);
    const call: Call = { operation: 'user.get', target: undefined, read: true };
    const token = credentialOf(context);
    const path = await accountPath(token);
    if (!path.ok) return path;
    const read = await parsedRest(
      { ...call, method: 'GET', fetch: context.fetch, token, path: path.value },
      Viewer,
      signal,
    );
    if (!read.ok) return read;
    viewer = read.value;
    return ok(viewer);
  };
}
