import {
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
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import { parsedRest } from '../client/rest';
import { credentialOf } from '../client/token';
import { reviewRequestMarker } from '../forge/comments';
import { Pull } from '../forge/pulls';
import {
  maximumRepositories,
  overlapMilliseconds,
  readComments,
  repositoryPattern,
  toComment,
  viewerReader,
  type Comment,
  type GithubFeedContext,
  type Viewer,
} from './poll';
import { readReplies, reviewTexts } from './reviews';

/** The pull requests one poll reads of a repository, newest change first. */
const reviewPageSize = 30;

/** The mentions one repository keeps, newest last, so a mention that waits for a review still running is offered again; shortcut: an eleventh newer mention in the repository forgets the oldest, raise it if reviews ever wait behind that many. */
const maximumMentions = 10;

const Listed = z
  .array(
    Pull.extend({
      title: z.string().max(4096),
      body: z.string().max(1_048_576).nullable(),
      updated_at: z.iso.datetime(),
      labels: z.array(z.object({ name: z.string().max(200) })).max(100),
      requested_reviewers: z
        .array(z.object({ id: z.int() }))
        .max(100)
        .default([]),
      requested_teams: z
        .array(z.object({ slug: z.string().max(100) }))
        .max(100)
        .default([]),
    }),
  )
  .max(reviewPageSize);

type Listed = z.output<typeof Listed>[number];

const HeadCommit = z.object({ author: z.object({ id: z.int() }).nullable() });

const Asked = z.strictObject({ number: z.int().min(1), comment: z.int().min(1) });

type Asked = z.output<typeof Asked>;

const Mentions = z.strictObject({
  repository: z.string().regex(repositoryPattern),
  since: z.iso.datetime(),
  asked: z.array(Asked).max(maximumMentions),
});

type Mentions = z.output<typeof Mentions>;

const Position = z.strictObject({
  turn: z.int().min(0).max(maximumRepositories),
  mentions: z.array(Mentions).max(maximumRepositories).default([]),
});

/**
 * Whether a pull request is handed to EDGAR by its label or a review request: it carries the mount's review label, or asks the token's account or one of the mount's review teams for a review.
 * @param pull The pull request.
 * @param options The mount's review label and review teams.
 * @param viewer The token's account id, when it was read.
 * @returns True when it is handed over.
 */
function requested(
  pull: Listed,
  options: GithubFeedContext['options'],
  viewer: number | undefined,
): boolean {
  const label = options.review_label;
  const teams = options.review_teams ?? [];
  return (
    (label !== undefined && pull.labels.some((each) => each.name === label)) ||
    pull.requested_reviewers.some((each) => each.id === viewer) ||
    pull.requested_teams.some((each) => teams.includes(each.slug.toLowerCase()))
  );
}

/**
 * Whether a pull request may be offered at all: it is not an open draft, unless a person asked for its review by label, review request or mention, since a draft is often where a review is wanted first. A pull request from a fork is offered too, so its run tells the person why it is not reviewed, and stops before any checkout.
 * @param pull The pull request.
 * @param asked Whether a person asked for its review.
 * @returns True when it may be offered.
 */
function offerable(pull: Listed, asked: boolean): boolean {
  return asked || !(pull.draft && pull.state === 'open');
}

/**
 * Whether EDGAR may have pushed a pull request's head: it is open and comes from a branch of the repository itself, never a fork, which EDGAR never pushes to.
 * @param repository The repository.
 * @param pull The pull request.
 * @returns True when it may have.
 */
function pushable(repository: string, pull: Listed): boolean {
  return (
    pull.state === 'open' && pull.head.repo?.full_name.toLowerCase() === repository.toLowerCase()
  );
}

/**
 * Reads the open pull requests handed over by label or review request whose newest commit the token's account pushed, one call each, so EDGAR's own fixes on a pull request start no second review.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param pulls The handed open pull requests from branches of the repository.
 * @param viewer The token's account id.
 * @param signal Cancels the calls.
 * @returns The numbers of those pull requests, or the classified failure.
 */
async function ownHeads(
  context: GithubFeedContext,
  repository: string,
  pulls: readonly Listed[],
  viewer: number,
  signal: AbortSignal,
): Promise<Result<ReadonlySet<number>, ProviderError>> {
  const call: Call = { operation: 'commits.get', target: repository, read: true };
  const token = credentialOf(context);
  const own = new Set<number>();
  for (const pull of pulls) {
    const path = `/repos/${repository}/commits/${pull.head.sha}`;
    const head = await parsedRest(
      { ...call, method: 'GET', fetch: context.fetch, token, path },
      HeadCommit,
      signal,
    );
    if (!head.ok) return head;
    if (head.value.author?.id === viewer) own.add(pull.number);
  }
  return ok(own);
}

/**
 * Finds the number of the pull request a comment was posted on; a comment on an issue that is not a pull request has none.
 * @param comment The comment.
 * @returns The number, or undefined.
 */
function pullNumberOf(comment: Comment): number | undefined {
  const number = /\/pull\/([1-9][0-9]{0,9})#/.exec(comment.html_url)?.[1];
  return number === undefined ? undefined : Number(number);
}

/**
 * Whether a comment asks EDGAR for a review: a person wrote it, not the token's own account, and its first line that is neither blank nor quoted reads `@<account> review`, in any case, the account's login without `[bot]`.
 * @param comment The comment.
 * @param viewer The token's account.
 * @returns True when it asks.
 */
function asksForReview(comment: Comment, viewer: Viewer): boolean {
  const user = comment.user;
  if (user === null || user.type !== 'User' || user.id === viewer.id) return false;
  const line = (comment.body ?? '')
    .split('\n')
    .map((each) => each.trim())
    .find((each) => each !== '' && !each.startsWith('>'));
  const account = viewer.login.replace(/\[bot\]$/i, '');
  return line?.split(/\s+/).join(' ').toLowerCase() === `@${account} review`.toLowerCase();
}

/**
 * Whether a comment is EDGAR's own request for its review, posted when a card asks: the token's account wrote it and it carries the review-request marker.
 * @param comment The comment.
 * @param viewer The token's account.
 * @returns True when it is.
 */
function ownRequest(comment: Comment, viewer: Viewer): boolean {
  return comment.user?.id === viewer.id && comment.body?.includes(reviewRequestMarker) === true;
}

/**
 * Reads one page of a repository's comments since its sweep stands: it keeps the newest comment asking EDGAR for a review on each pull request, EDGAR's own request from a card always and a person's mention with mentions on, and it hands on every other comment on a pull request, and each reply in a line comment's thread read since the same time, so a person's reply reaches the review that waits on it; a first sweep starts at the overlap before now, so a new mount acts on no old comment.
 * @param context The token, the fetcher and the mount's options.
 * @param repository The repository.
 * @param saved The repository's sweep, if one was kept.
 * @param viewer The token's account, when the poll read it.
 * @param signal Cancels the call.
 * @returns The repository's sweep next, the pull requests whose mention this sweep found new, the comments on pull requests, and whether the sweep is done, or the classified failure.
 */
async function sweepComments(
  context: GithubFeedContext,
  repository: string,
  saved: Mentions | undefined,
  viewer: Viewer | undefined,
  signal: AbortSignal,
): Promise<
  Result<
    {
      readonly mentions: Mentions;
      readonly fresh: ReadonlySet<number>;
      readonly comments: readonly FeedComment[];
      readonly done: boolean;
    },
    ProviderError
  >
> {
  const since = saved?.since ?? new Date(Date.now() - overlapMilliseconds).toISOString();
  const read = await readComments(context, repository, since, signal);
  if (!read.ok) return read;
  const replies = await readReplies(context, repository, since, signal);
  if (!replies.ok) return replies;
  const mentioning = (comment: Comment) =>
    viewer !== undefined &&
    (ownRequest(comment, viewer) ||
      (context.options.review_mentions === true && asksForReview(comment, viewer)));
  const onPulls = read.value.comments.flatMap((comment) => {
    const number = pullNumberOf(comment);
    return number === undefined ? [] : [{ number, comment }];
  });
  const found = onPulls.flatMap(({ number, comment }) =>
    mentioning(comment) ? [{ number, comment: comment.id }] : [],
  );
  const comments = onPulls.flatMap(({ comment }) =>
    mentioning(comment) ? [] : (toComment(repository, comment, viewer) ?? []),
  );
  const { asked, fresh } = keptMentions(saved?.asked ?? [], found);
  const mentions = { repository, since: read.value.since ?? since, asked };
  return ok({ mentions, fresh, comments: [...comments, ...replies.value], done: read.value.done });
}

/**
 * Keeps the newest mention of each pull request, the newest pull requests last, and names those whose mention was not kept before this sweep.
 * @param before The mentions kept before this sweep.
 * @param found The mentions this sweep read, oldest first.
 * @returns The mentions kept now, and the numbers of the pull requests with a new one.
 */
function keptMentions(
  before: readonly Asked[],
  found: readonly Asked[],
): { readonly asked: Asked[]; readonly fresh: ReadonlySet<number> } {
  const asked = found.reduce<readonly Asked[]>(
    (kept, each) => [...kept.filter((old) => old.number !== each.number), each],
    before,
  );
  const fresh = found.filter(
    (each) => !before.some((old) => old.number === each.number && old.comment === each.comment),
  );
  return {
    asked: asked.slice(-maximumMentions),
    fresh: new Set(fresh.map((each) => each.number)),
  };
}

/**
 * Maps a pull request to a feed item, one per pull request, with its text untrusted, its link built on github.com, and the request that hands it over: its head commit while its label or a review request hands it over, and the newest comment that mentions EDGAR, so a new push or a new mention asks for a new review, and its branch, where a card it names may be; a merged or closed pull request closes its item.
 * shortcut: the version is the pull request's updated time, which GitHub moves with each push, comment, label and review request.
 * @param call The list call the pull request came from.
 * @param pull The pull request.
 * @param handed Whether its label or a review request hands it over.
 * @param mention The comment id of its newest mention, if any.
 * @returns The feed item, or a bad answer when its id does not fit.
 */
function pullItem(
  call: Call & { readonly target: string },
  pull: Listed,
  handed: boolean,
  mention: number | undefined,
): Result<FeedItem, ProviderError> {
  const repository = call.target;
  const parsed = upstreamId.safeParse(`${repository}#${pull.number}`);
  if (!parsed.success) return err(badAnswer(call, parsed.error.issues));
  const request = [
    ...(handed ? [pull.head.sha] : []),
    ...(mention === undefined ? [] : [`comment:${mention}`]),
  ];
  return ok({
    upstreamId: parsed.data,
    key: `${repository}#${pull.number}`,
    version: pull.updated_at,
    author: { id: pull.user === null ? 'unknown' : String(pull.user.id), email: undefined },
    title: untrusted(pull.title),
    body: untrusted(pull.body ?? ''),
    labels: pull.labels.map((label) => label.name),
    url: `https://github.com/${repository}/pull/${pull.number}`,
    state: pull.merged_at === null ? pull.state : 'merged',
    request: request.join(' '),
    branch: pull.head.ref,
  });
}

/**
 * Reads the pull requests of one repository changed last, newest first.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param signal Cancels the call.
 * @returns The pull requests, or the classified failure.
 */
async function listPulls(
  context: GithubFeedContext,
  repository: string,
  signal: AbortSignal,
): Promise<Result<readonly Listed[], ProviderError>> {
  const query = new URLSearchParams({
    state: 'all',
    sort: 'updated',
    direction: 'desc',
    per_page: String(reviewPageSize),
  });
  const call: Call = { operation: 'pulls.list', target: repository, read: true };
  const token = credentialOf(context);
  const path = `/repos/${repository}/pulls?${query.toString()}`;
  return parsedRest({ ...call, method: 'GET', fetch: context.fetch, token, path }, Listed, signal);
}

/**
 * Whether a poll reads the token's account: to match review requests or mentions, or to tell who pushed an open pull request its label or a review team hands over.
 * @param context The mount's options.
 * @param repository The repository.
 * @param pulls The pull requests read.
 * @returns True when it reads it.
 */
function readsViewer(
  context: GithubFeedContext,
  repository: string,
  pulls: readonly Listed[],
): boolean {
  const { options } = context;
  if (options.review_requests === true || options.review_mentions === true) return true;
  return pulls.some((pull) => pushable(repository, pull) && requested(pull, options, undefined));
}

/**
 * Maps the pull requests handed to EDGAR to feed items: those its label or a review request hands over, and those a kept mention asks about, except an open one whose newest commit EDGAR pushed, which only a mention this sweep found new offers, so EDGAR's own fix starts no second review; and every merged or closed one, whatever handed it over, so a review that still waits on it is cancelled.
 * shortcut: a new mention on a pull request EDGAR pushed to is offered on the poll that finds it only, so one read while that review is still between steps is lost; keep the head each mention was read at if that is ever seen.
 * @param context The options, the token and the fetcher.
 * @param repository The repository.
 * @param pulls The pull requests read.
 * @param mentions The repository's kept mentions, and the pull requests whose mention this sweep found new.
 * @param viewer The token's account id, when it was read.
 * @param signal Cancels the calls.
 * @returns The feed items, or the classified failure.
 */
async function itemsOf(
  context: GithubFeedContext,
  repository: string,
  pulls: readonly Listed[],
  mentions: { readonly asked: readonly Asked[]; readonly fresh: ReadonlySet<number> },
  viewer: number | undefined,
  signal: AbortSignal,
): Promise<Result<readonly FeedItem[], ProviderError>> {
  const mentioned = new Set(mentions.asked.map((each) => each.number));
  const offered = pulls.filter((pull) =>
    offerable(pull, mentioned.has(pull.number) || requested(pull, context.options, viewer)),
  );
  const handed = offered.filter((pull) => requested(pull, context.options, viewer));
  const open = handed.filter((pull) => pushable(repository, pull));
  const own =
    viewer === undefined || open.length === 0
      ? ok(new Set<number>())
      : await ownHeads(context, repository, open, viewer, signal);
  if (!own.ok) return own;
  const call = { operation: 'pulls.list', target: repository, read: true };
  const items: FeedItem[] = [];
  for (const pull of offered) {
    const pushed = own.value.has(pull.number);
    const by = handed.includes(pull) && !pushed;
    const kept = mentions.asked.find((each) => each.number === pull.number)?.comment;
    const mention = pushed && !mentions.fresh.has(pull.number) ? undefined : kept;
    if (pull.state === 'open' && !by && mention === undefined) continue;
    const item = pullItem(call, pull, by, mention);
    if (!item.ok) return item;
    items.push(item.value);
  }
  return ok(items);
}

/**
 * Reads the texts of the reviews on the open pull requests a poll hands over, by label, review request or kept mention, since the repository's sweep stands, one call each, so an answer written in a review's own text reaches the review that waits on it; with EDGAR's account unread, none, since its own reviews could not be told apart.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param handed The pull requests read, and the items the poll offers.
 * @param saved The repository's sweep, if one was kept.
 * @param viewer The token's account id, when it was read.
 * @param signal Cancels the calls.
 * @returns The reviews' texts as feed comments, or the classified failure.
 */
async function reviewAnswers(
  context: GithubFeedContext,
  repository: string,
  handed: { readonly pulls: readonly Listed[]; readonly items: readonly FeedItem[] },
  saved: Mentions | undefined,
  viewer: number | undefined,
  signal: AbortSignal,
): Promise<Result<readonly FeedComment[], ProviderError>> {
  const keys = new Set(handed.items.map((item) => item.key));
  const open = handed.pulls.flatMap((pull) =>
    pull.state === 'open' && keys.has(`${repository}#${pull.number}`) ? [pull.number] : [],
  );
  if (viewer === undefined || open.length === 0) return ok([]);
  const since = saved?.since ?? new Date(Date.now() - overlapMilliseconds).toISOString();
  return reviewTexts(context, repository, open, since, viewer, signal);
}

/**
 * Reads the newest changed pull requests of one repository, visiting the repositories in turn, and offers those handed to EDGAR; it also reads one page of the repository's comments since its sweep, for mentions and for replies on pull requests, and the texts of the reviews on each open one it offers, and stays on the repository until that sweep is done.
 * shortcut: reads the 30 pull requests changed last in each repository; raise `reviewPageSize` if more change between two visits.
 * @param context The options, the token and the fetcher.
 * @param viewerOf Reads the token's account, once per feeder.
 * @param position Where the last poll ended.
 * @param signal Cancels the calls.
 * @returns The page, complete once the last repository was read, or the classified failure.
 */
async function pollPulls(
  context: GithubFeedContext,
  viewerOf: ReturnType<typeof viewerReader>,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const repositories = context.options.repos ?? [];
  const at = savedPosition(Position, position, { turn: 0, mentions: [] });
  const turn = at.turn % Math.max(repositories.length, 1);
  const repository = repositories[turn];
  if (repository === undefined)
    return ok({ items: [], next: feedPosition.parse('{"turn":0,"mentions":[]}'), complete: true });
  const pulls = await listPulls(context, repository, signal);
  if (!pulls.ok) return pulls;
  const viewer = readsViewer(context, repository, pulls.value) ? await viewerOf(signal) : undefined;
  if (viewer !== undefined && !viewer.ok) return viewer;
  const saved = at.mentions.find((each) => each.repository === repository);
  const swept = await sweepComments(context, repository, saved, viewer?.value, signal);
  if (!swept.ok) return swept;
  const { mentions: kept, fresh, comments, done } = swept.value;
  const items = await itemsOf(
    context,
    repository,
    pulls.value,
    { asked: kept.asked, fresh },
    viewer?.value.id,
    signal,
  );
  if (!items.ok) return items;
  const handed = { pulls: pulls.value, items: items.value };
  const texts = await reviewAnswers(context, repository, handed, saved, viewer?.value.id, signal);
  if (!texts.ok) return texts;
  const said = [...comments, ...texts.value];
  const complete = done && turn + 1 === repositories.length;
  const mentions = repositories.flatMap((name) =>
    name === repository ? [kept] : at.mentions.filter((each) => each.repository === name),
  );
  const next = { turn: complete ? 0 : turn + (done ? 1 : 0), mentions };
  return ok({
    items: items.value,
    ...(said.length === 0 ? {} : { comments: said }),
    next: feedPosition.parse(JSON.stringify(next)),
    complete,
  });
}

/**
 * Builds the review lane's feeder: the pull requests of the configured repositories handed to EDGAR by the mount's review label, a review request to its own account or a review team, or a comment that mentions it asking for a review, one item each, closed once merged or closed.
 * @param context The options, the token and the host's fetcher.
 * @returns The feeder.
 */
export function reviewFeeder(context: GithubFeedContext): Feeder {
  const viewerOf = viewerReader(context);
  return { poll: (position, signal) => pollPulls(context, viewerOf, position, signal) };
}
