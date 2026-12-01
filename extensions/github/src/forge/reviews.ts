import {
  marker,
  ok,
  type NoteReply,
  type PostedReview,
  type ProviderError,
  type Result,
  type ReviewDismissal,
  type ReviewNote,
  type ReviewRequest,
} from '@edgar/core';
import { z } from 'zod';
import { reviewOperation } from '../client/mapping';
import { Review, ReviewComment } from '../feeder/reviews';
import { send, validNames, type GithubForgeContext } from './request';

/** The reviews or line comments asked for in one page. */
const pageSize = 100;

/** The most pages read in one lookup. */
const pageLimit = 10;

/** The longest text GitHub takes for a review, in characters. */
const reviewTextLimit = 65_536;

/** The line that ends a review text cut to fit. */
const cutLine = 'The rest of this review is on the run page.';

/** A line comment of a pull request as its own list gives it, with its line range as posted, its review and the comment it replies to. */
const Note = ReviewComment.extend({
  id: z.int().min(1),
  html_url: z.url().max(2048),
  original_line: z.int().nullable().optional(),
  original_start_line: z.int().nullable().optional(),
  in_reply_to_id: z.int().min(1).optional(),
  pull_request_review_id: z.int().nullable().optional(),
});

type Note = z.output<typeof Note>;

/** GitHub's review event for each verdict; there is none for approving. */
const events: Readonly<Record<ReviewRequest['verdict'], 'COMMENT' | 'REQUEST_CHANGES'>> = {
  comment: 'COMMENT',
  changes: 'REQUEST_CHANGES',
};

/**
 * Reads every page of a pull request list, up to the page limit.
 * shortcut: stops after 1000 entries, so a lookup past them misses its marker and writes again; page by the Link header if a pull request ever gets there.
 * @param context The token and the fetcher.
 * @param call The repository, the list's path without its query, and the operation.
 * @param item One entry's schema.
 * @param signal Cancels the calls.
 * @returns Every entry, in GitHub's order, or the failure.
 */
async function everyPage<T>(
  context: GithubForgeContext,
  call: { readonly repository: string; readonly path: string; readonly operation: string },
  item: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<readonly T[], ProviderError>> {
  const entries: T[] = [];
  for (let page = 1; page <= pageLimit; page += 1) {
    const path = `${call.path}?per_page=${pageSize}&page=${page}`;
    const read = await send(
      context,
      { method: 'GET', path, operation: call.operation, repository: call.repository },
      z.array(item).max(pageSize),
      signal,
    );
    if (!read.ok) return read;
    entries.push(...read.value);
    if (read.value.length < pageSize) break;
  }
  return ok(entries);
}

/**
 * Builds the GitHub text of a note or a reply in its thread: its body, then any suggestion in a fence longer than every run of backticks inside it, so the code cannot close the fence early.
 * @param note The note or the reply.
 * @returns The text.
 */
export function noteText(note: Pick<ReviewNote, 'body' | 'suggestion'>): string {
  if (note.suggestion === undefined) return note.body;
  const longest = (note.suggestion.match(/`+/g) ?? []).reduce(
    (most, run) => Math.max(most, run.length),
    0,
  );
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const code =
    note.suggestion === '' || note.suggestion.endsWith('\n')
      ? note.suggestion
      : `${note.suggestion}\n`;
  return `${note.body}\n\n${fence}suggestion\n${code}${fence}`;
}

/**
 * Builds one entry of a review's comments: on the new side, at the range's last line, with its first line only for a range.
 * @param note The note.
 * @returns GitHub's comment.
 */
function commentOf(note: ReviewNote) {
  return {
    path: note.path,
    line: note.end,
    side: 'RIGHT',
    body: noteText(note),
    ...(note.start < note.end ? { start_line: note.start, start_side: 'RIGHT' } : {}),
  };
}

/**
 * Joins a review's parts into text that fits in a given room: every part when they all fit, else the leading parts that fit whole, or the first part cut when not even it fits, then a line saying the rest is on the run page.
 * @param parts The review's text, then each note's text.
 * @param room The characters the text may take.
 * @returns The text.
 */
function fitted(parts: readonly string[], room: number): string {
  const whole = parts.join('\n\n');
  if (whole.length <= room) return whole;
  const space = room - cutLine.length - 2;
  let kept = '';
  for (const part of parts) {
    const next = kept === '' ? part : `${kept}\n\n${part}`;
    if (next.length > space) break;
    kept = next;
  }
  const start =
    kept === '' ? (parts[0] ?? '').slice(0, space).replace(/[\uD800-\uDBFF]$/, '') : kept;
  return `${start}\n\n${cutLine}`;
}

/**
 * Pairs each requested note with the line comment GitHub placed for it, by path and the range it was posted on, each comment used once, since GitHub empties the current range of a note a later push made outdated; a note GitHub did not place is left out.
 * @param notes The requested notes.
 * @param placed The review's line comments.
 * @returns Each placed note's path, first line and id.
 */
function paired(notes: readonly ReviewNote[], placed: readonly Note[]): PostedReview['notes'] {
  const left = [...placed];
  return notes.flatMap((note) => {
    const index = left.findIndex(
      (comment) =>
        comment.path === note.path &&
        comment.original_line === note.end &&
        (comment.original_start_line ?? comment.original_line) === note.start,
    );
    const [found] = index === -1 ? [] : left.splice(index, 1);
    return found === undefined
      ? []
      : [{ path: note.path, start: note.start, end: note.end, id: String(found.id) }];
  });
}

/**
 * Finds the review that carries a marker, or posts it with the marker at the end of its text; when GitHub refuses a note outside the diff, such as on a renamed or binary file, posts it again under the same marker with every note's text in the review's text and no note, cut to GitHub's limit with a line saying the rest is on the run page.
 * @param context The token and the fetcher.
 * @param request The review.
 * @param signal Cancels the calls.
 * @returns The review as GitHub holds it with the notes it was posted with, or the failure.
 */
async function postOnce(
  context: GithubForgeContext,
  request: ReviewRequest,
  signal: AbortSignal,
): Promise<
  Result<
    { readonly review: z.output<typeof Review>; readonly notes: readonly ReviewNote[] },
    ProviderError
  >
> {
  const { repository, pull } = request;
  const stamp = marker(request.operationId);
  const path = `/repos/${repository}/pulls/${pull}/reviews`;
  const listed = await everyPage(
    context,
    { repository, path, operation: 'pulls.reviews' },
    Review,
    signal,
  );
  if (!listed.ok) return listed;
  const prior = listed.value.find((review) => review.body?.includes(stamp) === true);
  if (prior !== undefined) return ok({ review: prior, notes: request.notes });
  const post = (text: string, notes: readonly ReviewNote[]) =>
    send(
      context,
      {
        method: 'POST',
        path,
        body: {
          commit_id: request.commit,
          event: events[request.verdict],
          body: `${text}\n\n${stamp}`,
          comments: notes.map(commentOf),
        },
        operation: reviewOperation,
        repository,
      },
      Review,
      signal,
    );
  const sent = await post(request.body, request.notes);
  if (sent.ok) return ok({ review: sent.value, notes: request.notes });
  if (sent.error.code !== 'error_github_note_outside_diff') return sent;
  const room = reviewTextLimit - stamp.length - 2;
  const again = await post(fitted([request.body, ...request.notes.map(noteText)], room), []);
  return again.ok ? ok({ review: again.value, notes: [] }) : again;
}

/**
 * Posts a review with notes on line ranges once per operation: a review on the pull request that already carries the operation's marker is read back, not posted again; it comments or asks for changes, never approves.
 * @param context The token and the fetcher.
 * @param request The repository, pull request, commit, verdict, text, notes and operation id.
 * @param signal Cancels the calls.
 * @returns The review's id and link, and each placed note's id, none when GitHub refused a note outside the diff and the notes went into the text, or the failure.
 */
export async function review(
  context: GithubForgeContext,
  request: ReviewRequest,
  signal: AbortSignal,
): Promise<Result<PostedReview, ProviderError>> {
  const named = validNames(reviewOperation, [
    ['repository', request.repository],
    ['pull request', String(request.pull)],
    ['commit', request.commit],
  ]);
  if (!named.ok) return named;
  const posted = await postOnce(context, request, signal);
  if (!posted.ok) return posted;
  const { review: made, notes } = posted.value;
  const found = { id: String(made.id), url: made.html_url };
  if (notes.length === 0) return ok({ ...found, notes: [] });
  const path = `/repos/${request.repository}/pulls/${request.pull}/comments`;
  const call = { repository: request.repository, path, operation: 'pulls.comments' };
  const comments = await everyPage(context, call, Note, signal);
  if (!comments.ok) return comments;
  const own = comments.value.filter((note) => note.pull_request_review_id === made.id);
  return ok({ ...found, notes: paired(notes, own) });
}

/**
 * Replies in a review note's thread once per operation: a reply to that note that already carries the operation's marker is read back, not posted again.
 * @param context The token and the fetcher.
 * @param reply The repository, pull request, note id, text, any suggestion and operation id.
 * @param signal Cancels the calls.
 * @returns The reply's id and link, or the failure.
 */
export async function replyNote(
  context: GithubForgeContext,
  reply: NoteReply,
  signal: AbortSignal,
): Promise<Result<{ readonly id: string; readonly url: string }, ProviderError>> {
  const { repository, pull, note } = reply;
  const operation = 'pulls.comments.reply';
  const named = validNames(operation, [
    ['repository', repository],
    ['pull request', String(pull)],
    ['review note', note],
  ]);
  if (!named.ok) return named;
  const stamp = marker(reply.operationId);
  const base = `/repos/${repository}/pulls/${pull}/comments`;
  const call = { repository, path: base, operation: 'pulls.comments' };
  const listed = await everyPage(context, call, Note, signal);
  if (!listed.ok) return listed;
  const prior = listed.value.find(
    (comment) => String(comment.in_reply_to_id) === note && comment.body.includes(stamp),
  );
  if (prior !== undefined) return ok({ id: String(prior.id), url: prior.html_url });
  const body = { body: `${noteText(reply)}\n\n${stamp}` };
  const path = `${base}/${note}/replies`;
  const sent = await send(
    context,
    { method: 'POST', path, body, operation, repository },
    Note,
    signal,
  );
  return sent.ok ? ok({ id: String(sent.value.id), url: sent.value.html_url }) : sent;
}

/**
 * Withdraws Edgar's own review that asks for changes, with a message: a review GitHub no longer holds as asking for changes, such as one dismissed before, is success with no write. It never approves.
 * @param context The token and the fetcher.
 * @param dismissal The repository, pull request, review id and message.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure, such as GitHub's refusal on a protected branch.
 */
export async function dismissReview(
  context: GithubForgeContext,
  dismissal: ReviewDismissal,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const { repository, pull } = dismissal;
  const operation = 'pulls.reviews.dismiss';
  const named = validNames(operation, [
    ['repository', repository],
    ['pull request', String(pull)],
    ['review', dismissal.review],
  ]);
  if (!named.ok) return named;
  const path = `/repos/${repository}/pulls/${pull}/reviews/${dismissal.review}`;
  const read = await send(
    context,
    { method: 'GET', path, operation: 'pulls.reviews.get', repository },
    Review,
    signal,
  );
  if (!read.ok) return read;
  if (read.value.state !== 'CHANGES_REQUESTED') return ok(undefined);
  const body = { message: dismissal.message, event: 'DISMISS' };
  const sent = await send(
    context,
    { method: 'PUT', path: `${path}/dismissals`, body, operation, repository },
    Review,
    signal,
  );
  return sent.ok ? ok(undefined) : sent;
}
