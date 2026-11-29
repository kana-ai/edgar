import { ok, type FeedComment, type ProviderError, type Result } from '@edgar/core';
import { commentPageSize, Comments, toComment } from '../feeder/poll';
import { pullReviews } from '../feeder/reviews';
import { send, validNames, type GithubForgeContext } from './request';

/**
 * Reads the conversation comments on one pull request and its reviews that ask for changes, written since a time, with the ids and shape the feeder gives them, so a comment both read is stored once.
 * shortcut: reads the first page of conversation comments since the time; page on if a watched pull request ever gets more than a page between two passes.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param since The time the comments are read from.
 * @param signal Cancels the calls.
 * @returns The comments and reviews, oldest first, or the failure.
 */
export async function comments(
  context: GithubForgeContext,
  repository: string,
  number: number,
  since: Date,
  signal: AbortSignal,
): Promise<Result<readonly FeedComment[], ProviderError>> {
  const operation = 'issues.comments';
  const named = validNames(operation, [
    ['repository', repository],
    ['pull request', String(number)],
  ]);
  if (!named.ok) return named;
  const query = new URLSearchParams({
    since: since.toISOString(),
    per_page: String(commentPageSize),
  });
  const path = `/repos/${repository}/issues/${number}/comments?${query.toString()}`;
  const listed = await send(
    context,
    { method: 'GET', path, operation, repository },
    Comments,
    signal,
  );
  if (!listed.ok) return listed;
  const reviews = await pullReviews(context, repository, number, since.toISOString(), signal);
  if (!reviews.ok) return reviews;
  const conversation = listed.value.flatMap((comment) => toComment(repository, comment) ?? []);
  return ok(
    [...conversation, ...reviews.value].toSorted(
      (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
    ),
  );
}
