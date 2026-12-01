import {
  marker,
  ok,
  type NoteReplies,
  type NoteReply,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { query, validNames, type GithubForgeContext } from './request';
import { noteText, replyNote } from './reviews';

/** The operation of the batched replies, as the failures and the log name it. */
const repliesOperation = 'pulls.reviews.replies';

/** Reads the pull request's node id, the account's own pending review, if any, and each review thread with its comments. */
const threadsDocument = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      reviews(states: [PENDING], first: 1) { nodes { id } }
      reviewThreads(first: 100) {
        nodes { id isResolved comments(first: 100) { nodes { databaseId body } } }
      }
    }
  }
}`;

/** Opens a pending review on the pull request, which holds the replies until it is submitted. */
const openDocument = `mutation($input: AddPullRequestReviewInput!) {
  addPullRequestReview(input: $input) { pullRequestReview { id } }
}`;

/** Adds one reply to a thread inside the pending review. */
const replyDocument = `mutation($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { id } }
}`;

/** Submits the pending review as a comment, so its replies show as one review. */
const submitDocument = `mutation($input: SubmitPullRequestReviewInput!) {
  submitPullRequestReview(input: $input) { pullRequestReview { id } }
}`;

/** Deletes a pending review, so replies it holds are never submitted after they went out on their own. */
const deleteDocument = `mutation($input: DeletePullRequestReviewInput!) {
  deletePullRequestReview(input: $input) { pullRequestReview { id } }
}`;

/** Marks a review thread resolved. */
const resolveDocument = `mutation($input: ResolveReviewThreadInput!) {
  resolveReviewThread(input: $input) { thread { id isResolved } }
}`;

/** A review thread: its node id, whether it is resolved, and its comments, the note first. */
const Thread = z.object({
  id: z.string().min(1).max(200),
  isResolved: z.boolean(),
  comments: z.object({
    nodes: z.array(z.object({ databaseId: z.int().nullable(), body: z.string() })).max(100),
  }),
});

type Thread = z.output<typeof Thread>;

/** The pull request as the threads query reads it; null when GitHub has no such pull request. */
const Threads = z.object({
  repository: z
    .object({
      pullRequest: z
        .object({
          id: z.string().min(1).max(200),
          reviews: z.object({ nodes: z.array(z.object({ id: z.string().min(1).max(200) })) }),
          reviewThreads: z.object({ nodes: z.array(Thread).max(100) }),
        })
        .nullable(),
    })
    .nullable(),
});

/** The answer of the mutation that opens a pending review. */
const Opened = z.object({
  addPullRequestReview: z.object({ pullRequestReview: z.object({ id: z.string().min(1) }) }),
});

/** One reply in a thread, with the thread it goes into. */
interface Placed {
  readonly reply: NoteReplies['replies'][number];
  readonly thread: Thread;
}

/** What the replies need from the pull request: its node id, any pending review, and each reply placed in its thread, with whether it is still owed. */
interface Plan {
  readonly pull: string;
  readonly pending: string | undefined;
  readonly placed: readonly (Placed & { readonly owed: boolean })[];
}

/**
 * Reads the pull request's threads and places each reply in the thread its note opens; a reply whose note GitHub no longer has gets none, and one whose thread already holds its marker is not owed.
 * shortcut: reads the first 100 threads and the first 100 comments of each, so a note past them gets no reply; page the threads if a review ever holds that many.
 * @param context The token and the fetcher.
 * @param batch The repository, pull request and replies.
 * @param signal Cancels the call.
 * @returns The plan, undefined when GitHub has no such pull request, or the failure.
 */
async function planOf(
  context: GithubForgeContext,
  batch: NoteReplies,
  signal: AbortSignal,
): Promise<Result<Plan | undefined, ProviderError>> {
  const [owner = '', name = ''] = batch.repository.split('/');
  const read = await query(
    context,
    {
      operation: repliesOperation,
      repository: batch.repository,
      document: threadsDocument,
      variables: { owner, name, number: batch.pull },
    },
    Threads,
    signal,
  );
  if (!read.ok) return read;
  const found = read.value.repository?.pullRequest;
  if (found === null || found === undefined) return ok(undefined);
  const threads = found.reviewThreads.nodes;
  const placed = batch.replies.flatMap((reply) => {
    const thread = threads.find(
      (each) => String(each.comments.nodes[0]?.databaseId) === reply.note,
    );
    if (thread === undefined) return [];
    const stamp = marker(reply.operationId);
    const owed = !thread.comments.nodes.some((comment) => comment.body.includes(stamp));
    return [{ reply, thread, owed }];
  });
  return ok({ pull: found.id, pending: found.reviews.nodes[0]?.id, placed });
}

/**
 * Sends one mutation of the batch.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param mutation The document and its input.
 * @param schema The answer's schema.
 * @param signal Cancels the call.
 * @returns The answer's data, or the failure.
 */
function mutate<T>(
  context: GithubForgeContext,
  repository: string,
  mutation: { readonly document: string; readonly input: Readonly<Record<string, unknown>> },
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<Result<T, ProviderError>> {
  const { document, input } = mutation;
  const request = { operation: repliesOperation, repository, document, variables: { input } };
  return query(context, request, schema, signal);
}

/**
 * Posts the owed replies as one review: opens a pending review, or takes the one a lost answer left, adds each reply to its thread with its marker, then submits it as a comment.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param plan The pull request's node id, any pending review and the owed replies.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
async function batched(
  context: GithubForgeContext,
  repository: string,
  plan: Plan,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  let review = plan.pending;
  if (review === undefined) {
    const input = { pullRequestId: plan.pull };
    const opened = await mutate(
      context,
      repository,
      { document: openDocument, input },
      Opened,
      signal,
    );
    if (!opened.ok) return opened;
    review = opened.value.addPullRequestReview.pullRequestReview.id;
  }
  for (const { reply, thread } of plan.placed.filter((each) => each.owed)) {
    const body = `${noteText(reply)}\n\n${marker(reply.operationId)}`;
    const input = { pullRequestReviewId: review, pullRequestReviewThreadId: thread.id, body };
    const sent = await mutate(
      context,
      repository,
      { document: replyDocument, input },
      z.unknown(),
      signal,
    );
    if (!sent.ok) return sent;
  }
  const input = { pullRequestReviewId: review, event: 'COMMENT' };
  const submitted = await mutate(
    context,
    repository,
    { document: submitDocument, input },
    z.unknown(),
    signal,
  );
  return submitted.ok ? ok(undefined) : submitted;
}

/**
 * Deletes the pending review a refused batch left, read again since the batch may have opened it, so the replies it holds never reach the pull request a second time with the next round's review.
 * shortcut: a failed delete is passed over, so the replies still go out on their own; the next round's batch then submits the leftover, which repeats them once.
 * @param context The token and the fetcher.
 * @param batch The repository, pull request and replies.
 * @param signal Cancels the calls.
 * @returns Once the pending review is deleted, or none was left.
 */
async function discarded(
  context: GithubForgeContext,
  batch: NoteReplies,
  signal: AbortSignal,
): Promise<void> {
  const again = await planOf(context, batch, signal);
  const pending = again.ok ? again.value?.pending : undefined;
  if (pending === undefined) return;
  const input = { pullRequestReviewId: pending };
  await mutate(context, batch.repository, { document: deleteDocument, input }, z.unknown(), signal);
}

/**
 * Posts each owed reply on its own in its note's thread, as replies went before GitHub took them as one review; a note GitHub no longer has gets none.
 * @param context The token and the fetcher.
 * @param batch The repository and pull request.
 * @param owed The owed replies.
 * @param signal Cancels the calls.
 * @returns Nothing, or the first other failure.
 */
async function oneByOne(
  context: GithubForgeContext,
  batch: NoteReplies,
  owed: readonly NoteReplies['replies'][number][],
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  for (const each of owed) {
    const reply: NoteReply = { ...each, repository: batch.repository, pull: batch.pull };
    const sent = await replyNote(context, reply, signal);
    if (!sent.ok && sent.error.kind !== 'not_found') return sent;
  }
  return ok(undefined);
}

/**
 * Replies in the threads of several review notes as one review, so the pull request's timeline shows one event, each reply once per its operation id, then resolves each of those threads; a lost answer's pending review is submitted on the next call. When GitHub refuses the review, the pending review it may have left is deleted and each owed reply is posted on its own instead, so none is lost or repeated.
 * @param context The token and the fetcher.
 * @param batch The repository, pull request and replies.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
export async function replyNotes(
  context: GithubForgeContext,
  batch: NoteReplies,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const named = validNames(repliesOperation, [
    ['repository', batch.repository],
    ['pull request', String(batch.pull)],
    ...batch.replies.map((reply): ['review note', string] => ['review note', reply.note]),
  ]);
  if (!named.ok) return named;
  const plan = await planOf(context, batch, signal);
  if (!plan.ok || plan.value === undefined) return plan.ok ? ok(undefined) : plan;
  const owed = plan.value.placed.filter((each) => each.owed).map((each) => each.reply);
  if (owed.length > 0 || plan.value.pending !== undefined) {
    const sent = await batched(context, batch.repository, plan.value, signal);
    const refused =
      !sent.ok && sent.error.progress === 'refused' && sent.error.retry !== 'temporary';
    if (!sent.ok && !refused) return sent;
    if (refused) await discarded(context, batch, signal);
    const alone = refused ? await oneByOne(context, batch, owed, signal) : ok(undefined);
    if (!alone.ok) return alone;
  }
  return resolved(context, batch.repository, plan.value, signal);
}

/**
 * Marks each thread a reply went into resolved, once each, skipping one already resolved.
 * @param context The token and the fetcher.
 * @param repository The repository.
 * @param plan The placed replies.
 * @param signal Cancels the calls.
 * @returns Nothing, or the failure.
 */
async function resolved(
  context: GithubForgeContext,
  repository: string,
  plan: Plan,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const open = new Set(
    plan.placed.filter((each) => !each.thread.isResolved).map((each) => each.thread.id),
  );
  for (const threadId of open) {
    const input = { threadId };
    const done = await mutate(
      context,
      repository,
      { document: resolveDocument, input },
      z.unknown(),
      signal,
    );
    if (!done.ok) return done;
  }
  return ok(undefined);
}
