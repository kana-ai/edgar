import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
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
