import { describe, expect, test } from 'bun:test';
import { marker, operationId, type Fetcher, Secret } from '@edgar/core';
import { generateKeyPairSync } from 'node:crypto';
import { z } from 'zod';
import { maximumCommentPages, skewMilliseconds } from '../../src/tracker/find';
import { githubTracker } from '../../src/tracker/write';
import { answer, captured, fixture, owed, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const operation = operationId('row-1', 1);

/**
 * Builds a tracker over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The tracker and what it sent.
 */
function trackerWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    tracker: githubTracker({
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: fake.fetch,
    }),
    sent: fake.sent,
  };
}

/**
 * Builds a page of comments with the given bodies.
 * @param bodies The bodies.
 * @returns The answer.
 */
function comments(bodies: readonly string[]): Response {
  return answer(
    200,
    bodies.map((body, index) => ({ id: index + 1, user: { id: 1000001 }, body })),
  );
}

/**
 * Builds a fake GitHub that answers by path: the token's user, and one page of comments.
 * @param viewer The token user's id.
 * @param page The comments it lists.
 * @returns The fetcher.
 */
function byPath(
  viewer: number,
  page: readonly { readonly user: number; readonly body: string }[],
): Fetcher {
  return async (url) =>
    new URL(url).pathname === '/user'
      ? answer(200, { id: viewer })
      : answer(
          200,
          page.map((comment, index) => ({
            id: index + 1,
            user: { id: comment.user },
            body: comment.body,
          })),
        );
}

/**
 * Answers the token user call with the user who wrote the captured comments.
 * @returns The answer.
 */
function me(): Response {
  return answer(200, { id: 1000001 });
}

describe('githubTracker.find', () => {
  test.each([
    [1000001, 'present'],
    [42, 'absent'],
  ] as const)(
    'counts a marker only on a comment by the token user, here %p: %s',
    async (author, expected) => {
      const tracker = githubTracker({
        environment: { GITHUB_TOKEN: new Secret('ghp_token') },
        fetch: byPath(1000001, [{ user: author, body: `Done.\n\n${marker(operation)}` }]),
      });
      expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toEqual({
        ok: true,
        value: expected,
      });
    },
  );

  test("counts a marker on a comment by the App's bot when the mount signs in as a GitHub App", async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const paths: string[] = [];
    const fetch: Fetcher = async (url) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/app') return answer(200, { id: 123456, slug: 'edgar-app' });
      if (path.endsWith('/access_tokens'))
        return answer(201, { token: 'ghs_app', expires_at: '2099-01-01T00:00:00Z' });
      if (path.startsWith('/users/')) return answer(200, { id: 77, login: 'edgar-app[bot]' });
      return answer(200, [{ id: 1, user: { id: 77 }, body: `Done.\n\n${marker(operation)}` }]);
    };
    const environment = {
      GITHUB_APP_ID: '123456',
      GITHUB_APP_INSTALLATION_ID: '42',
      GITHUB_APP_PRIVATE_KEY: new Secret(privateKey),
    };
    const tracker = githubTracker({ environment, fetch });
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toEqual({
      ok: true,
      value: 'present',
    });
    expect(paths).toContain('/users/edgar-app%5Bbot%5D');
    expect(paths).not.toContain('/user');
  });

  test('says a comment is absent when no comment since the write was queued carries the marker', async () => {
    const { tracker, sent } = trackerWith([me(), await fixture('comments')]);
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toEqual({
      ok: true,
      value: 'absent',
    });
    const url = new URL(sent[1]?.url ?? '');
    expect(url.pathname).toBe('/repos/octocat/Hello-World/issues/566/comments');
    const since = new Date(Date.parse('2026-11-20T10:00:00.000Z') - skewMilliseconds).toISOString();
    expect(url.searchParams.get('since')).toBe(since);
  });

  test('says a comment is present when one carries the marker', async () => {
    const body = (await captured('comments')).body;
    const marked = z
      .array(z.looseObject({}))
      .parse(body)
      .map((each) => ({ ...each, body: `Done.\n\n${marker(operation)}` }));
    const { tracker } = trackerWith([me(), answer(200, marked)]);
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toEqual({
      ok: true,
      value: 'present',
    });
  });

  test('reads further pages until it finds the marker', async () => {
    const full = comments(Array.from({ length: 100 }, () => 'other'));
    const { tracker, sent } = trackerWith([me(), full, comments([marker(operation)])]);
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toEqual({
      ok: true,
      value: 'present',
    });
    expect(new URL(sent[2]?.url ?? '').searchParams.get('page')).toBe('2');
  });

  test('fails rather than guess when too many comments arrived to read back', async () => {
    const pages = Array.from({ length: maximumCommentPages }, () =>
      comments(Array.from({ length: 100 }, () => 'other')),
    );
    const { tracker } = trackerWith([me(), ...pages]);
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_readback_incomplete', retry: 'permanent' },
    });
  });

  test('passes a failed read-back through', async () => {
    const { tracker } = trackerWith([await fixture('errors/limited')]);
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_rate_limited' },
    });
  });

  test.each([
    ['closed', 'present'],
    ['open', 'absent'],
  ] as const)('compares the issue state with %s: %s', async (desired, expected) => {
    const { tracker } = trackerWith([answer(200, { state: 'closed', labels: [] })]);
    expect(await tracker.find(owed('status', desired), signal)).toEqual({
      ok: true,
      value: expected,
    });
  });

  test.each([
    ['["bug","edgar"]', 'present'],
    ['["edgar"]', 'absent'],
  ] as const)('compares the labels with %s: %s', async (desired, expected) => {
    const { tracker } = trackerWith([
      answer(200, { state: 'open', labels: [{ name: 'edgar' }, { name: 'bug' }] }),
    ]);
    expect(await tracker.find(owed('labels', desired), signal)).toEqual({
      ok: true,
      value: expected,
    });
  });

  test.each([
    ['carries the label alone', [{ name: 'edgar: review' }], 'open', 'present'],
    ['lacks the label', [{ name: 'edgar: working' }], 'open', 'absent'],
    [
      'still carries an earlier label',
      [{ name: 'edgar: review' }, { name: 'edgar: working' }],
      'open',
      'absent',
    ],
    ['is closed', [], 'closed', 'present'],
  ] as const)('reads back a move on an issue that %s', async (_case, labels, state, expected) => {
    const move = JSON.stringify({
      state: 'edgar: review',
      ahead: [],
      behind: ['edgar: working'],
      stage: 'review',
    });
    const { tracker } = trackerWith([answer(200, { state, labels })]);
    expect(await tracker.find(owed('status', move), signal)).toEqual({ ok: true, value: expected });
  });

  test('maps an issue of the wrong shape to a bad answer', async () => {
    const { tracker } = trackerWith([answer(200, { state: 'open' })]);
    expect(await tracker.find(owed('status', 'open'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_bad_answer', operation: 'issues.get' },
    });
  });

  test.each([
    [1000001, 'present'],
    [42, 'absent'],
  ] as const)('finds the eyes reaction of the token user %p: %s', async (viewer, expected) => {
    const { tracker, sent } = trackerWith([
      answer(200, { id: viewer }),
      await fixture('reactions'),
    ]);
    expect(await tracker.find(owed('reaction:seen', ''), signal)).toEqual({
      ok: true,
      value: expected,
    });
    expect(new URL(sent[1]?.url ?? '').searchParams.get('content')).toBe('eyes');
  });
});
