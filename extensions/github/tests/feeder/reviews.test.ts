import { describe, expect, test } from 'bun:test';
import { Secret, untrusted, upstreamId } from '@edgar/core';
import { z } from 'zod';
import { pullReviews, readReviews, reviewTexts } from '../../src/feeder/reviews';
import { answer, captured, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const repo = 'octocat/Hello-World';

const since = '2026-11-20T10:00:00Z';

/**
 * Builds a pull request as GitHub lists it.
 * @param number Its number.
 * @param ref Its head branch.
 * @param updated When it last changed.
 * @returns The pull request.
 */
function pullAt(number: number, ref: string, updated: string) {
  return { number, updated_at: updated, head: { ref } };
}

/**
 * Builds a review as GitHub lists it.
 * @param id Its id.
 * @param state Its state, such as CHANGES_REQUESTED.
 * @param submitted When it was submitted.
 * @param body Its text.
 * @returns The review.
 */
function reviewAt(id: number, state: string, submitted: string, body = 'Please split this.') {
  return {
    id,
    user: { id: 583231 },
    body,
    state,
    html_url: `https://github.com/${repo}/pull/3#pullrequestreview-${id}`,
    submitted_at: submitted,
  };
}

/**
 * Reads the reviews over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns What the read returned, and the paths it asked for.
 */
async function readWith(answers: readonly Response[]) {
  const fake = replay(answers);
  const context = {
    options: { repos: [repo] },
    environment: { GITHUB_TOKEN: new Secret('ghp_token') },
    fetch: fake.fetch,
  };
  const result = await readReviews(context, repo, since, signal);
  return { result, paths: fake.sent.map((each) => new URL(each.url).pathname) };
}

describe('readReviews', () => {
  test("takes a review asking for changes on EDGAR's open pull request as a comment there, with its line comments", async () => {
    const { result, paths } = await readWith([
      answer(200, [
        pullAt(3, 'edgar/run-1', '2026-11-20T10:05:00Z'),
        pullAt(4, 'feature/login', '2026-11-20T10:05:00Z'),
        pullAt(5, 'edgar/run-2', '2026-11-20T09:00:00Z'),
      ]),
      answer(200, [
        reviewAt(10, 'APPROVED', '2026-11-20T10:01:00Z'),
        reviewAt(11, 'CHANGES_REQUESTED', '2026-11-20T09:30:00Z'),
        reviewAt(12, 'CHANGES_REQUESTED', '2026-11-20T10:04:00Z'),
      ]),
      answer(200, [{ path: 'src/app.ts', line: 12, body: 'Name this for what it holds.' }]),
    ]);
    expect(paths).toEqual([
      `/repos/${repo}/pulls`,
      `/repos/${repo}/pulls/3/reviews`,
      `/repos/${repo}/pulls/3/reviews/12/comments`,
    ]);
    expect(result).toEqual({
      ok: true,
      value: [
        {
          commentId: 'review:12',
          on: upstreamId.parse(`${repo}#3`),
          onUrl: `https://github.com/${repo}/pull/3`,
          author: { id: '583231', email: undefined },
          body: untrusted('Please split this.\n\nsrc/app.ts:12\nName this for what it holds.'),
          url: `https://github.com/${repo}/pull/3#pullrequestreview-12`,
          createdAt: '2026-11-20T10:04:00Z',
          source: 'pull',
        },
      ],
    });
  });

  test('takes the line comments alone of a review with no text', async () => {
    const { result } = await readWith([
      answer(200, [pullAt(3, 'edgar/run-1', '2026-11-20T10:05:00Z')]),
      answer(200, [reviewAt(12, 'CHANGES_REQUESTED', '2026-11-20T10:04:00Z', '')]),
      answer(200, [{ path: 'README.md', line: null, body: 'Say why.' }]),
    ]);
    expect(result.ok && result.value.map((comment) => String(comment.body))).toEqual([
      'README.md\nSay why.',
    ]);
  });

  test("reads no review when none of the open pull requests is EDGAR's", async () => {
    const { result, paths } = await readWith([
      answer(200, [pullAt(4, 'feature/login', '2026-11-20T10:05:00Z')]),
    ]);
    expect([result, paths.length]).toEqual([{ ok: true, value: [] }, 1]);
  });

  test('passes a failed read of the reviews through', async () => {
    const { result } = await readWith([
      answer(200, [pullAt(3, 'edgar/run-1', '2026-11-20T10:05:00Z')]),
      answer(502, null),
    ]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_unavailable' } });
  });

  test('maps a list of the wrong shape to a bad answer', async () => {
    const { result } = await readWith([answer(200, [{ number: 'three' }])]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_bad_answer' } });
  });

  test('returns a bad answer, without a call, for a pull request whose id does not fit an upstream id', async () => {
    const fake = replay([]);
    const context = { environment: { GITHUB_TOKEN: new Secret('ghp_token') }, fetch: fake.fetch };
    const long = `octocat/${'a'.repeat(300)}`;
    const result = await pullReviews(context, long, 3, since, signal);
    expect([result.ok || result.error.code, fake.sent.length]).toEqual([
      'error_github_bad_answer',
      0,
    ]);
  });
});

describe('reviewTexts', () => {
  /** EDGAR's own account id. */
  const edgar = 4000099;

  /**
   * Reads the review texts of some pull requests over a fake fetcher.
   * @param answers The fetcher's answers.
   * @param numbers The pull requests.
   * @returns What the read returned, and the paths it asked for.
   */
  async function textsWith(answers: readonly Response[], numbers: readonly number[]) {
    const fake = replay(answers);
    const context = { environment: { GITHUB_TOKEN: new Secret('ghp_token') }, fetch: fake.fetch };
    const result = await reviewTexts(context, repo, numbers, since, edgar, signal);
    return { result, paths: fake.sent.map((each) => new URL(each.url).pathname) };
  }

  test("hands on the text of each review that comments or asks for changes since the sweep, by anyone but EDGAR's account, with one call per pull request", async () => {
    const [base] = z
      .array(z.looseObject({ user: z.looseObject({}) }))
      .parse((await captured('forge/reviews/listed')).body);
    if (base === undefined) throw new Error('the fixture holds one review');
    const at = (id: number, fields: Record<string, unknown>) => ({
      ...base,
      id,
      html_url: `https://github.com/${repo}/pull/3#pullrequestreview-${id}`,
      submitted_at: '2026-11-20T10:01:00Z',
      ...fields,
    });
    const { result, paths } = await textsWith(
      [
        answer(200, [
          at(1, { body: 'Apply all' }),
          at(2, { state: 'CHANGES_REQUESTED', body: 'Skip' }),
          at(3, { state: 'APPROVED', body: 'Apply all' }),
          at(4, { body: 'Apply all', user: { ...base.user, id: edgar } }),
          at(5, { body: '  ' }),
          at(6, { body: 'Apply all', submitted_at: '2026-11-20T09:00:00Z' }),
        ]),
        answer(200, []),
      ],
      [3, 4],
    );
    expect(paths).toEqual([`/repos/${repo}/pulls/3/reviews`, `/repos/${repo}/pulls/4/reviews`]);
    expect(
      result.ok &&
        result.value.map((comment) => [
          comment.commentId,
          String(comment.on),
          String(comment.body),
        ]),
    ).toEqual([
      ['review:1', `${repo}#3`, 'Apply all'],
      ['review:2', `${repo}#3`, 'Skip'],
    ]);
  });

  test('passes a failed read of the reviews through', async () => {
    const { result } = await textsWith([answer(502, null)], [3]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_unavailable' } });
  });
});
