import { marker, Secret, type NoteReplies } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { replyNotes } from '../../src/forge/threads';
import { answer, captured, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const Graphql = z.object({ query: z.string(), variables: z.record(z.string(), z.unknown()) });

/**
 * Builds a forge context over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The context and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    context: { environment: { GITHUB_TOKEN: new Secret('ghp_forge_token') }, fetch: fake.fetch },
    sent: fake.sent,
  };
}

/**
 * Names each GraphQL call sent by its first field, and each REST call by its method and path.
 * @param sent What the fetcher received.
 * @returns The names, in order.
 */
function calls(sent: ReturnType<typeof contextWith>['sent']): string[] {
  return sent.map((call) => {
    const path = new URL(call.url).pathname;
    if (path !== '/graphql') return `${call.init.method ?? 'GET'} ${path}`;
    const { query } = Graphql.parse(call.body);
    return /\{\s*(\w+)/.exec(query)?.[1] ?? 'unknown';
  });
}

/**
 * Reads the input of the GraphQL call at an index.
 * @param sent What the fetcher received.
 * @param index The call's index.
 * @returns Its input.
 */
function inputAt(sent: ReturnType<typeof contextWith>['sent'], index: number): unknown {
  return Graphql.parse(sent[index]?.body).variables.input;
}

/**
 * Loads the captured threads with a change to the pull request.
 * @param change Changes the pull request.
 * @returns The answer.
 */
async function threadsWith(
  change: (pull: Record<string, unknown>) => Record<string, unknown>,
): Promise<Response> {
  const found = await captured('forge/reviews/threads');
  const Body = z.object({
    data: z.object({
      repository: z.object({ pullRequest: z.record(z.string(), z.unknown()) }),
    }),
  });
  const body = Body.parse(found.body);
  return answer(200, {
    data: { repository: { pullRequest: change(body.data.repository.pullRequest) } },
  });
}

const batch: NoteReplies = {
  repository: 'acme/app',
  pull: 7,
  replies: [
    { note: '90000001', body: 'Applied in 1234567.', operationId: 'run-1:note:F1' },
    { note: '90000002', body: 'Applied in 1234567.', operationId: 'run-1:note:F2' },
  ],
};

describe('replyNotes', () => {
  test('posts every reply in one review, then resolves each thread', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/reviews/threads'),
      await fixture('forge/reviews/opened'),
      await fixture('forge/reviews/replied'),
      await fixture('forge/reviews/replied'),
      await fixture('forge/reviews/submitted'),
      await fixture('forge/reviews/resolved'),
      await fixture('forge/reviews/resolved'),
    ]);
    expect(await replyNotes(context, batch, signal)).toEqual({ ok: true, value: undefined });
    expect(calls(sent)).toEqual([
      'repository',
      'addPullRequestReview',
      'addPullRequestReviewThreadReply',
      'addPullRequestReviewThreadReply',
      'submitPullRequestReview',
      'resolveReviewThread',
      'resolveReviewThread',
    ]);
    expect(inputAt(sent, 1)).toEqual({ pullRequestId: 'PR_kwDOAAAAAA0000007' });
    expect(inputAt(sent, 2)).toEqual({
      pullRequestReviewId: 'PRR_kwDOAAAAAA0000020',
      pullRequestReviewThreadId: 'PRRT_kwDOAAAAAA0000002',
      body: `Applied in 1234567.\n\n${marker('run-1:note:F1')}`,
    });
    expect(inputAt(sent, 4)).toEqual({
      pullRequestReviewId: 'PRR_kwDOAAAAAA0000020',
      event: 'COMMENT',
    });
    expect([inputAt(sent, 5), inputAt(sent, 6)]).toEqual([
      { threadId: 'PRRT_kwDOAAAAAA0000002' },
      { threadId: 'PRRT_kwDOAAAAAA0000003' },
    ]);
  });

  test('sends no reply a thread already holds and opens no review, only resolves', async () => {
    const stamp = marker('run-1:note:F1');
    const { context, sent } = contextWith([
      await threadsWith((pull) => ({
        ...pull,
        reviewThreads: {
          nodes: [
            {
              id: 'PRRT_kwDOAAAAAA0000002',
              isResolved: false,
              comments: {
                nodes: [
                  { databaseId: 90000001, body: 'Name it.' },
                  { databaseId: 90000006, body: `Applied in 1234567.\n\n${stamp}` },
                ],
              },
            },
          ],
        },
      })),
      await fixture('forge/reviews/resolved'),
    ]);
    const one = { ...batch, replies: batch.replies.slice(0, 1) };
    expect(await replyNotes(context, one, signal)).toEqual({ ok: true, value: undefined });
    expect(calls(sent)).toEqual(['repository', 'resolveReviewThread']);
  });

  test('submits the pending review a lost answer left, without opening a second one', async () => {
    const { context, sent } = contextWith([
      await threadsWith((pull) => ({ ...pull, reviews: { nodes: [{ id: 'PRR_pending' }] } })),
      await fixture('forge/reviews/replied'),
      await fixture('forge/reviews/submitted'),
      await fixture('forge/reviews/resolved'),
    ]);
    const one = { ...batch, replies: batch.replies.slice(0, 1) };
    expect((await replyNotes(context, one, signal)).ok).toBe(true);
    expect(calls(sent)).toEqual([
      'repository',
      'addPullRequestReviewThreadReply',
      'submitPullRequestReview',
      'resolveReviewThread',
    ]);
    expect(inputAt(sent, 2)).toEqual({ pullRequestReviewId: 'PRR_pending', event: 'COMMENT' });
  });

  test('posts each reply on its own when GitHub refuses the review, so none is lost', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/reviews/threads'),
      await fixture('forge/reviews/forbidden'),
      await fixture('forge/reviews/threads'),
      await fixture('forge/reviews/comments'),
      await fixture('forge/reviews/reply'),
      await fixture('forge/reviews/resolved'),
    ]);
    const one = { ...batch, replies: batch.replies.slice(0, 1) };
    expect(await replyNotes(context, one, signal)).toEqual({ ok: true, value: undefined });
    expect(calls(sent)).toEqual([
      'repository',
      'addPullRequestReview',
      'repository',
      'GET /repos/acme/app/pulls/7/comments',
      'POST /repos/acme/app/pulls/7/comments/90000001/replies',
      'resolveReviewThread',
    ]);
  });

  test('deletes the pending review a batch refused partway left, before each reply goes out on its own', async () => {
    const { context, sent } = contextWith([
      await fixture('forge/reviews/threads'),
      await fixture('forge/reviews/opened'),
      await fixture('forge/reviews/forbidden'),
      await threadsWith((pull) => ({ ...pull, reviews: { nodes: [{ id: 'PRR_left' }] } })),
      await fixture('forge/reviews/deleted'),
      await fixture('forge/reviews/comments'),
      await fixture('forge/reviews/reply'),
      await fixture('forge/reviews/resolved'),
    ]);
    const one = { ...batch, replies: batch.replies.slice(0, 1) };
    expect(await replyNotes(context, one, signal)).toEqual({ ok: true, value: undefined });
    expect(calls(sent)).toEqual([
      'repository',
      'addPullRequestReview',
      'addPullRequestReviewThreadReply',
      'repository',
      'deletePullRequestReview',
      'GET /repos/acme/app/pulls/7/comments',
      'POST /repos/acme/app/pulls/7/comments/90000001/replies',
      'resolveReviewThread',
    ]);
    expect(inputAt(sent, 4)).toEqual({ pullRequestReviewId: 'PRR_left' });
  });

  test('gives a note GitHub no longer has no reply', async () => {
    const { context, sent } = contextWith([await fixture('forge/reviews/threads')]);
    const gone = {
      ...batch,
      replies: [{ note: '90000099', body: 'x', operationId: 'run-1:gone' }],
    };
    expect(await replyNotes(context, gone, signal)).toEqual({ ok: true, value: undefined });
    expect(calls(sent)).toEqual(['repository']);
  });

  test('refuses a note id that is not a number without a request', async () => {
    const { context, sent } = contextWith([]);
    const bad = { ...batch, replies: [{ note: '../1', body: 'x', operationId: 'run-1:bad' }] };
    expect(await replyNotes(context, bad, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_name_invalid' },
    });
    expect(sent).toEqual([]);
  });
});
