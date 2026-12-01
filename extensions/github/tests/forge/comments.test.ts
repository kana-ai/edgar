import { describe, expect, test } from 'bun:test';
import { Secret, untrusted, upstreamId } from '@edgar/core';
import { comments } from '../../src/forge/comments';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const repo = 'octo/example';

const since = new Date('2026-11-29T16:30:00Z');

/**
 * Reads one pull request's comments over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns What the read returned, and the paths and queries it asked for.
 */
async function readWith(answers: readonly Response[]) {
  const fake = replay(answers);
  const context = { environment: { GITHUB_TOKEN: new Secret('ghp_test') }, fetch: fake.fetch };
  const read = await comments(context, repo, 9, since, signal);
  return { read, asked: fake.sent.map((sent) => new URL(sent.url)) };
}

describe('comments', () => {
  test("reads a pull request's conversation comments since a time and its change requests, oldest first, with the feeder's ids", async () => {
    const conversation = {
      id: 77,
      html_url: `https://github.com/${repo}/pull/9#issuecomment-77`,
      issue_url: `https://api.github.com/repos/${repo}/issues/9`,
      body: 'Also rename the flag.',
      user: { id: 4242 },
      created_at: '2026-11-29T16:40:00Z',
      updated_at: '2026-11-29T16:40:00Z',
    };
    const review = {
      id: 5,
      user: { id: 4242 },
      body: 'Please document the parameter.',
      state: 'CHANGES_REQUESTED',
      html_url: `https://github.com/${repo}/pull/9#pullrequestreview-5`,
      submitted_at: '2026-11-29T16:33:00Z',
    };
    const { read, asked } = await readWith([
      answer(200, [conversation]),
      answer(200, []),
      answer(200, [review, { ...review, id: 6, state: 'COMMENTED' }]),
      answer(200, []),
    ]);
    expect(read).toMatchObject({
      ok: true,
      value: [
        { commentId: 'review:5', on: `${repo}#9`, author: { id: '4242' }, source: 'pull' },
        { commentId: '77', on: `${repo}#9`, author: { id: '4242' }, source: 'pull' },
      ],
    });
    expect(read.ok && read.value.length).toBe(2);
    expect(asked[0]?.pathname).toBe(`/repos/${repo}/issues/9/comments`);
    expect(asked[0]?.searchParams.get('since')).toBe(since.toISOString());
  });

  test("reads the replies in the pull request's line comment threads since the time, each with the comment it answers, and not a comment that starts a thread", async () => {
    const line = {
      id: 90,
      html_url: `https://github.com/${repo}/pull/9#discussion_r90`,
      pull_request_url: `https://api.github.com/repos/${repo}/pulls/9`,
      body: 'Name the parameter.',
      user: { id: 4242 },
      created_at: '2026-11-29T16:35:00Z',
    };
    const reply = { ...line, id: 91, body: 'Apply', in_reply_to_id: 90 };
    const { read, asked } = await readWith([
      answer(200, []),
      answer(200, [
        line,
        { ...reply, html_url: `https://github.com/${repo}/pull/9#discussion_r91` },
      ]),
      answer(200, []),
    ]);
    expect(read).toEqual({
      ok: true,
      value: [
        {
          commentId: 'reply:91',
          on: upstreamId.parse(`${repo}#9`),
          onUrl: `https://github.com/${repo}/pull/9`,
          author: { id: '4242', email: undefined },
          body: untrusted('Apply'),
          url: `https://github.com/${repo}/pull/9#discussion_r91`,
          createdAt: '2026-11-29T16:35:00Z',
          source: 'pull',
          replyTo: '90',
        },
      ],
    });
    expect(asked[1]?.pathname).toBe(`/repos/${repo}/pulls/9/comments`);
    expect(asked[1]?.searchParams.get('since')).toBe(since.toISOString());
  });

  test('sends nothing for a repository name GitHub could not hold', async () => {
    const fake = replay([]);
    const context = { environment: { GITHUB_TOKEN: new Secret('ghp_test') }, fetch: fake.fetch };
    const read = await comments(context, 'not a repo', 9, since, signal);
    expect(read).toMatchObject({ ok: false, error: { code: 'error_github_name_invalid' } });
    expect(fake.sent).toEqual([]);
  });

  test('gives back the failure of the conversation read', async () => {
    const { read } = await readWith([answer(503, { message: 'unavailable' })]);
    expect(read.ok).toBe(false);
  });
});
