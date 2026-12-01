import { marker, ok, type FeedComment, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { commentPageSize, Comments, toComment } from '../feeder/poll';
import { pullReviews, threadReply, ThreadComments } from '../feeder/reviews';
import { label } from './pulls';
import { send, validNames, type GithubForgeContext } from './request';

/**
 * The label that asks Edgar's review of a pull request.
 * shortcut: a review mount whose `review_label` names another label never sees the request; read the label from the mount when a workspace renames it.
 */
export const reviewLabel = 'edgar-review';

/** The hidden marker on EDGAR's own comment that asks for its review of a pull request; the review feeder counts that comment as a mention. */
export const reviewRequestMarker = '<!-- edgar:review-request -->';

/** How far back a request for a review looks for the comment an earlier try posted. */
const requestLookback = 24 * 60 * 60 * 1000;

/**
 * Reads the conversation comments on one pull request, the replies in its line comments' threads and its reviews that ask for changes, written since a time, with the ids and shape the feeder gives them, so a comment both read is stored once.
 * shortcut: reads the first page of conversation comments and of line comments since the time; page on if a watched pull request ever gets more than a page between two passes.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param since The time the comments are read from.
 * @param signal Cancels the calls.
 * @returns The comments, replies and reviews, oldest first, or the failure.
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
  }).toString();
  const path = `/repos/${repository}/issues/${number}/comments?${query}`;
  const listed = await send(
    context,
    { method: 'GET', path, operation, repository },
    Comments,
    signal,
  );
  if (!listed.ok) return listed;
  const lines = await send(
    context,
    {
      method: 'GET',
      path: `/repos/${repository}/pulls/${number}/comments?${query}`,
      operation: 'pulls.comments',
      repository,
    },
    ThreadComments,
    signal,
  );
  if (!lines.ok) return lines;
  const reviews = await pullReviews(context, repository, number, since.toISOString(), signal);
  if (!reviews.ok) return reviews;
  const conversation = listed.value.flatMap((comment) => toComment(repository, comment) ?? []);
  const replies = lines.value.flatMap((comment) => threadReply(repository, comment) ?? []);
  return ok(
    [...conversation, ...replies, ...reviews.value].toSorted(
      (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
    ),
  );
}

/**
 * Asks for EDGAR's review of a pull request once per operation: adds the review label, then posts one comment saying a card asked, with the review-request marker and the operation's marker, unless a comment already carries the operation's marker; the comment is a new request, so the review runs again even on a commit it already reviewed.
 * shortcut: a retry finds its comment only among the first 100 updated in the last day, so a retry a day later posts again; page on and look further back if retries ever wait that long.
 * @param context The token and the fetcher.
 * @param repository The repository as owner/name.
 * @param number The pull request's number.
 * @param operation The operation id.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function requestReview(
  context: GithubForgeContext,
  repository: string,
  number: number,
  operation: string,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const labeled = await label(context, repository, number, [reviewLabel], signal);
  if (!labeled.ok) return labeled;
  const stamp = marker(operation);
  const query = new URLSearchParams({
    since: new Date(Date.now() - requestLookback).toISOString(),
    per_page: String(commentPageSize),
  }).toString();
  const path = `/repos/${repository}/issues/${number}/comments`;
  const listed = await send(
    context,
    { method: 'GET', path: `${path}?${query}`, operation: 'issues.comments', repository },
    Comments,
    signal,
  );
  if (!listed.ok) return listed;
  if (listed.value.some((comment) => comment.body?.includes(stamp) === true)) return ok(undefined);
  const text = 'A review of this pull request was asked for from a card; it will be posted here.';
  const posted = await send(
    context,
    {
      method: 'POST',
      path,
      body: { body: `${text}\n\n${reviewRequestMarker}\n${stamp}` },
      operation: 'comments.create',
      repository,
    },
    z.unknown(),
    signal,
  );
  return posted.ok ? ok(undefined) : posted;
}
