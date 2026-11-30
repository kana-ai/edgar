import {
  err,
  feedPosition,
  ok,
  savedPosition,
  untrusted,
  upstreamId,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type Fetcher,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import { issueAddress, rest } from '../client/rest';
import { credentialOf, type GithubVariables } from '../client/token';
import { maximumRepositories, viewerReader, type GithubFeedContext } from './poll';

/** What reading a pull request needs: the token and the host's fetcher. */
export interface GithubPullContext {
  readonly environment: GithubVariables;
  readonly fetch: Fetcher;
}

const Pull = z.object({
  state: z.enum(['open', 'closed']),
  merged_at: z.iso.datetime().nullable(),
});

/**
 * Reads whether a pull request is open, closed or merged.
 * @param context The token and the fetcher.
 * @param target The pull request as `owner/name#number`.
 * @param signal Cancels the call.
 * @returns The state, or the classified failure.
 */
export async function pullRequestState(
  context: GithubPullContext,
  target: string,
  signal: AbortSignal,
): Promise<Result<'open' | 'closed' | 'merged', ProviderError>> {
  const operation = 'pulls.get';
  const address = issueAddress(target, operation);
  if (!address.ok) return address;
  const path = `/repos/${address.value.repo}/pulls/${address.value.number}`;
  const token = credentialOf(context);
  const answer = await rest(
    { fetch: context.fetch, token, method: 'GET', path, operation, target },
    signal,
  );
  if (!answer.ok) return answer;
  const pull = Pull.safeParse(answer.value.body);
  if (!pull.success) return err(badAnswer({ operation, target, read: true }, pull.error.issues));
  if (pull.data.merged_at !== null) return ok('merged');
  return ok(pull.data.state);
}

/** The pull requests one poll reads of a repository, newest change first. */
const reviewPageSize = 30;

const Listed = z
  .array(
    z.object({
      number: z.int().min(1),
      title: z.string().max(4096),
      body: z.string().max(1_048_576).nullable(),
      state: z.enum(['open', 'closed']),
      merged_at: z.iso.datetime().nullable(),
      updated_at: z.iso.datetime(),
      user: z.object({ id: z.int() }).nullable(),
      labels: z.array(z.object({ name: z.string().max(200) })).max(100),
      requested_reviewers: z
        .array(z.object({ id: z.int() }))
        .max(100)
        .default([]),
      head: z.object({ repo: z.object({ full_name: z.string().max(140) }).nullable() }),
    }),
  )
  .max(reviewPageSize);

type Listed = z.output<typeof Listed>[number];

const Turn = z.strictObject({ turn: z.int().min(0).max(maximumRepositories) });

/**
 * Whether a pull request asks for a review: it comes from a branch of the repository itself, never a fork, and carries the mount's review label or asks the token's account for a review.
 * @param repo The repository.
 * @param pull The pull request.
 * @param label The review label, if the mount sets one.
 * @param viewer The token's account id, read only when the mount takes review requests.
 * @returns True when it asks.
 */
function asks(repo: string, pull: Listed, label: string | undefined, viewer: number | undefined) {
  if (pull.head.repo?.full_name.toLowerCase() !== repo.toLowerCase()) return false;
  const labelled = label !== undefined && pull.labels.some((each) => each.name === label);
  return labelled || pull.requested_reviewers.some((each) => each.id === viewer);
}

/**
 * Maps a pull request to a feed item, one per pull request, with its text untrusted and its link built on github.com; a merged or closed pull request closes its item.
 * shortcut: the version is the pull request's updated time, which moves with each push and also with a comment or a label; every new version of a pull request whose review runs links to that run, so a push during a review starts no second one.
 * @param repo The repository.
 * @param pull The pull request.
 * @returns The feed item.
 */
function pullItem(repo: string, pull: Listed): FeedItem {
  return {
    upstreamId: upstreamId.parse(`${repo}#${pull.number}`),
    key: `${repo}#${pull.number}`,
    version: pull.updated_at,
    author: { id: pull.user === null ? 'unknown' : String(pull.user.id), email: undefined },
    title: untrusted(pull.title),
    body: untrusted(pull.body ?? ''),
    labels: pull.labels.map((label) => label.name),
    url: `https://github.com/${repo}/pull/${pull.number}`,
    state: pull.merged_at === null ? pull.state : 'merged',
  };
}

/**
 * Reads the newest changed pull requests of one repository, visiting the repositories in turn, and offers those that ask for a review.
 * shortcut: reads the 30 pull requests changed last in each repository; raise `reviewPageSize` if more change between two visits.
 * @param context The options, the token and the fetcher.
 * @param viewerOf Reads the token's account id, once per feeder.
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
  const repos = context.options.repos ?? [];
  const turn = savedPosition(Turn, position, { turn: 0 }).turn % Math.max(repos.length, 1);
  const repo = repos[turn];
  const complete = repo === undefined || turn + 1 === repos.length;
  const next = feedPosition.parse(JSON.stringify({ turn: complete ? 0 : turn + 1 }));
  if (repo === undefined) return ok({ items: [], next, complete });
  const query = new URLSearchParams({
    state: 'all',
    sort: 'updated',
    direction: 'desc',
    per_page: String(reviewPageSize),
  });
  const call: Call = { operation: 'pulls.list', target: repo, read: true };
  const token = credentialOf(context);
  const path = `/repos/${repo}/pulls?${query.toString()}`;
  const answer = await rest({ ...call, method: 'GET', fetch: context.fetch, token, path }, signal);
  if (!answer.ok) return answer;
  const page = Listed.safeParse(answer.value.body);
  if (!page.success) return err(badAnswer(call, page.error.issues));
  const viewer = context.options.review_requests === true ? await viewerOf(signal) : undefined;
  if (viewer !== undefined && !viewer.ok) return viewer;
  const label = context.options.review_label;
  const items = page.data
    .filter((pull) => asks(repo, pull, label, viewer?.value))
    .map((pull) => pullItem(repo, pull));
  return ok({ items, next, complete });
}

/**
 * Builds the review lane's feeder: the pull requests of the configured repositories that carry the mount's review label or ask Edgar's own account for a review, one item each, closed once merged or closed.
 * @param context The options, the token and the host's fetcher.
 * @returns The feeder.
 */
export function reviewFeeder(context: GithubFeedContext): Feeder {
  const viewerOf = viewerReader(context);
  return { poll: (position, signal) => pollPulls(context, viewerOf, position, signal) };
}
