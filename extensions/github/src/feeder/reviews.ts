import {
  err,
  ok,
  runBranchPrefix,
  untrusted,
  upstreamId,
  type FeedComment,
  type ProviderError,
  type Result,
  type UpstreamId,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import { parsedRest } from '../client/rest';
import { credentialOf } from '../client/token';
import type { GithubFeedContext } from './poll';

/** The open pull requests asked for in one page, newest change first. */
const pullPageSize = 30;

/** The reviews, and the comments of one review, asked for in one page. */
const reviewPageSize = 100;

const Pulls = z
  .array(
    z.object({
      number: z.int().min(1),
      updated_at: z.iso.datetime(),
      head: z.object({ ref: z.string().max(255) }),
    }),
  )
  .max(pullPageSize);

/** A pull request review as GitHub lists it. */
export const Review = z.object({
  id: z.int().min(1),
  user: z.object({ id: z.int() }).nullable(),
  body: z.string().max(1_048_576).nullable(),
  state: z.string().max(30),
  html_url: z.url().max(2048),
  submitted_at: z.iso.datetime().nullable().optional(),
});

type Review = z.output<typeof Review>;

const Reviews = z.array(Review).max(reviewPageSize);

/** A review's line comment as GitHub lists it; its line is missing from a review's own list and null once outdated. */
export const ReviewComment = z.object({
  path: z.string().max(4096),
  line: z.int().nullable().optional(),
  body: z.string().max(65_536),
});

const ReviewComments = z.array(ReviewComment).max(reviewPageSize);

/** A line comment as a pull request's or a repository's list of them gives it, with the pull request it is on and, for a reply in a thread, the comment it answers. */
const ThreadComment = z.object({
  id: z.int().min(1),
  html_url: z.url().max(2048),
  pull_request_url: z.string().max(2048),
  body: z.string().max(65_536),
  user: z.object({ id: z.int() }).nullable(),
  created_at: z.iso.datetime(),
  in_reply_to_id: z.int().min(1).optional(),
});

/** One page of line comments as GitHub lists them. */
export const ThreadComments = z.array(ThreadComment).max(reviewPageSize);

/**
 * Maps a reply in a line comment's thread to a feed comment on its pull request, with its text untrusted and the id of the comment it answers; a comment that starts a thread is none, since EDGAR reads a person's word on its own notes only from their replies.
 * @param repository The repository.
 * @param comment The line comment.
 * @returns The feed comment, or undefined for a comment that starts a thread or names no pull request.
 */
export function threadReply(
  repository: string,
  comment: z.output<typeof ThreadComment>,
): FeedComment | undefined {
  const number = /\/pulls\/([1-9][0-9]{0,9})$/.exec(comment.pull_request_url)?.[1];
  const on = upstreamId.safeParse(`${repository}#${number ?? ''}`);
  if (comment.in_reply_to_id === undefined || number === undefined || !on.success) return undefined;
  return {
    commentId: `reply:${comment.id}`,
    on: on.data,
    onUrl: comment.html_url.split('#')[0] ?? comment.html_url,
    author: { id: comment.user === null ? 'unknown' : String(comment.user.id), email: undefined },
    body: untrusted(comment.body),
    url: comment.html_url,
    createdAt: comment.created_at,
    source: 'pull',
    replyTo: String(comment.in_reply_to_id),
  };
}

/**
 * Reads one page of a repository's line comments changed since a time, oldest change first, and keeps the replies in a thread.
 * shortcut: reads one page of 100 per sweep, so more replies than that in one window wait for the overlap of the next sweep; page on if a repository ever gets that many.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param since Where the comment sweep stands.
 * @param signal Cancels the call.
 * @returns The replies as feed comments, or the classified failure.
 */
export async function readReplies(
  context: Pick<GithubFeedContext, 'environment' | 'fetch'>,
  repository: string,
  since: string,
  signal: AbortSignal,
): Promise<Result<readonly FeedComment[], ProviderError>> {
  const query = new URLSearchParams({
    sort: 'updated',
    direction: 'asc',
    since,
    per_page: String(reviewPageSize),
  });
  const call: Call = { operation: 'pulls.comments', target: repository, read: true };
  const path = `/repos/${repository}/pulls/comments?${query.toString()}`;
  const listed = await page(context, call, path, ThreadComments, signal);
  if (!listed.ok) return listed;
  return ok(listed.value.flatMap((comment) => threadReply(repository, comment) ?? []));
}

/**
 * Reads one page from GitHub and parses it.
 * @param context The token and the fetcher.
 * @param call The operation and the repository.
 * @param path The path with its query.
 * @param schema The answer's schema.
 * @param signal Cancels the call.
 * @returns The parsed page, or the classified failure.
 */
async function page<T>(
  context: Pick<GithubFeedContext, 'environment' | 'fetch'>,
  call: Call,
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const token = credentialOf(context);
  return parsedRest(
    { ...call, method: 'GET', fetch: context.fetch, token, path, etag: null },
    schema,
    signal,
  );
}

/**
 * Maps a review that asks for changes to a comment on its pull request, its text the review's own followed by each line comment with the file and line it is on.
 * @param on The pull request's upstream id.
 * @param review The review, submitted.
 * @param lines The review's line comments.
 * @returns The feed comment, by the pull request, so it wakes the run that opened it as a comment there does.
 */
function toComment(
  on: UpstreamId,
  review: Review & { readonly submitted_at: string },
  lines: z.output<typeof ReviewComments>,
): FeedComment {
  const notes = lines.map(
    (line) => `${line.path}${typeof line.line === 'number' ? `:${line.line}` : ''}\n${line.body}`,
  );
  const text = [review.body ?? '', ...notes].filter((part) => part.trim() !== '').join('\n\n');
  return {
    commentId: `review:${review.id}`,
    on,
    onUrl: review.html_url.split('#')[0] ?? review.html_url,
    author: { id: review.user === null ? 'unknown' : String(review.user.id), email: undefined },
    body: untrusted(text),
    url: review.html_url,
    createdAt: review.submitted_at,
    source: 'pull',
  };
}

/**
 * Reads the reviews of one pull request that ask for changes, submitted since a time, each with its line comments.
 * shortcut: reads the first page of 100 reviews, oldest first, and the first 100 line comments of each, so a pull request past 100 reviews hides its newest; page on if one ever gets there.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param number The pull request's number.
 * @param since Where the comment sweep stands; null takes every review.
 * @param signal Cancels the calls.
 * @returns One feed comment per such review, or the classified failure; a pull request whose id does not fit is a bad answer.
 */
export async function pullReviews(
  context: Pick<GithubFeedContext, 'environment' | 'fetch'>,
  repository: string,
  number: number,
  since: string | null,
  signal: AbortSignal,
): Promise<Result<readonly FeedComment[], ProviderError>> {
  const base = `/repos/${repository}/pulls/${number}/reviews`;
  const call: Call = { operation: 'pulls.reviews', target: repository, read: true };
  const on = upstreamId.safeParse(`${repository}#${number}`);
  if (!on.success) return err(badAnswer(call, on.error.issues));
  const listed = await page(context, call, `${base}?per_page=${reviewPageSize}`, Reviews, signal);
  if (!listed.ok) return listed;
  const after = since === null ? 0 : Date.parse(since);
  const comments: FeedComment[] = [];
  for (const review of listed.value) {
    const submitted = review.submitted_at ?? null;
    if (review.state !== 'CHANGES_REQUESTED' || submitted === null) continue;
    if (Date.parse(submitted) < after) continue;
    const path = `${base}/${review.id}/comments?per_page=${reviewPageSize}`;
    const lines = await page(
      context,
      { ...call, operation: 'pulls.review_comments' },
      path,
      ReviewComments,
      signal,
    );
    if (!lines.ok) return lines;
    comments.push(toComment(on.data, { ...review, submitted_at: submitted }, lines.value));
  }
  return ok(comments);
}

/**
 * Reads the reviews of open pull requests handed to EDGAR's review, one call each, and keeps those submitted since a time that comment or ask for changes in their own text, by anyone but EDGAR's account, as comments on their pull request, so an answer written in a review's text, such as `Apply all`, reaches the review that waits on it as a comment there does; the review's line comments are left, since a reply under a note is read as a thread reply.
 * shortcut: reads the first page of 100 reviews of each, oldest first, so a pull request past 100 reviews hides its newest; page on if one ever gets there.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param numbers The open pull requests' numbers.
 * @param since Where the comment sweep stands.
 * @param viewer EDGAR's account id.
 * @param signal Cancels the calls.
 * @returns The reviews' texts as feed comments, or the classified failure.
 */
export async function reviewTexts(
  context: Pick<GithubFeedContext, 'environment' | 'fetch'>,
  repository: string,
  numbers: readonly number[],
  since: string,
  viewer: number,
  signal: AbortSignal,
): Promise<Result<readonly FeedComment[], ProviderError>> {
  const call: Call = { operation: 'pulls.reviews', target: repository, read: true };
  const after = Date.parse(since);
  const comments: FeedComment[] = [];
  for (const number of numbers) {
    const on = upstreamId.safeParse(`${repository}#${number}`);
    if (!on.success) return err(badAnswer(call, on.error.issues));
    const path = `/repos/${repository}/pulls/${number}/reviews?per_page=${reviewPageSize}`;
    const listed = await page(context, call, path, Reviews, signal);
    if (!listed.ok) return listed;
    for (const review of listed.value) {
      const submitted = review.submitted_at ?? null;
      const said = review.state === 'COMMENTED' || review.state === 'CHANGES_REQUESTED';
      if (!said || submitted === null || Date.parse(submitted) < after) continue;
      if (review.user === null || review.user.id === viewer) continue;
      if ((review.body ?? '').trim() === '') continue;
      comments.push(toComment(on.data, { ...review, submitted_at: submitted }, []));
    }
  }
  return ok(comments);
}

/**
 * Reads the reviews asking for changes on the open pull requests EDGAR opened in a repository, those on its `edgar/` branches changed since a time, so a reviewer who asks for changes wakes the run as a comment on the pull request does.
 * shortcut: reads the newest page of open pull requests only; raise `pullPageSize` if more of EDGAR's pull requests change between two visits.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param since Where the comment sweep stands; null takes every review.
 * @param signal Cancels the calls.
 * @returns The reviews as feed comments, oldest first, or the classified failure.
 */
export async function readReviews(
  context: GithubFeedContext,
  repository: string,
  since: string | null,
  signal: AbortSignal,
): Promise<Result<readonly FeedComment[], ProviderError>> {
  const query = new URLSearchParams({
    state: 'open',
    sort: 'updated',
    direction: 'desc',
    per_page: String(pullPageSize),
  });
  const call: Call = { operation: 'pulls.list', target: repository, read: true };
  const pulls = await page(
    context,
    call,
    `/repos/${repository}/pulls?${query.toString()}`,
    Pulls,
    signal,
  );
  if (!pulls.ok) return pulls;
  const after = since === null ? 0 : Date.parse(since);
  const ours = pulls.value.filter(
    (pull) => pull.head.ref.startsWith(runBranchPrefix) && Date.parse(pull.updated_at) >= after,
  );
  const comments: FeedComment[] = [];
  for (const pull of ours) {
    const found = await pullReviews(context, repository, pull.number, since, signal);
    if (!found.ok) return found;
    comments.push(...found.value);
  }
  return ok(
    comments.toSorted((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)),
  );
}
