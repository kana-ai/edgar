import { err, ok, Secret, type ProviderError } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { closedPulls, keptContains, patches, type ClosedCache } from '../../src/forge/closed';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/** A failure the forge answers with. */
const failed: ProviderError = {
  code: 'error_github_unavailable',
  kind: 'unavailable',
  message: 'GitHub is unavailable',
  fix: 'Try again.',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'github',
  operation: 'repos.compare',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/**
 * Builds a forge context over a fake fetcher, and an empty cache.
 * @param answers The fetcher's answers, in order.
 * @returns The context, the cache and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const cache: ClosedCache = { lists: new Map(), patches: new Map(), contains: new Map() };
  return {
    context: { environment: { GITHUB_TOKEN: new Secret('ghp_closed_token') }, fetch: fake.fetch },
    cache,
    sent: fake.sent,
  };
}

/**
 * Asks for the closed pull requests into main since a time.
 * @param since The earliest close.
 * @param fresh Whether a kept list may not answer.
 * @param pages The most pages to read.
 * @returns The request.
 */
function into(since: string, fresh = false, pages = 10) {
  return {
    repository: 'octo/example',
    base: 'main',
    since: new Date(since),
    fresh,
    pages,
  } as const;
}

/** The GraphQL answer listing one merged and one closed pull request, as GitHub sends it. */
const listed = {
  data: {
    viewer: { login: 'acme-reviewer' },
    repository: {
      pullRequests: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            number: 31,
            url: 'https://github.com/octo/example/pull/31',
            title: 'Bump minimatch to 3.1.2',
            merged: true,
            closedAt: '2026-01-01T12:00:00Z',
            updatedAt: '2026-01-01T12:00:00Z',
            mergedBy: { login: 'acme-maintainer' },
            mergeCommit: { oid: 'c'.repeat(40) },
            files: { nodes: [{ path: 'package.json' }, { path: 'yarn.lock' }] },
            timelineItems: { nodes: [{ actor: { login: 'acme-maintainer' } }] },
          },
          {
            number: 33,
            url: 'https://github.com/octo/example/pull/33',
            title: 'Bump minimatch to 3.1.1',
            merged: false,
            closedAt: '2025-11-01T12:00:00Z',
            updatedAt: '2025-11-02T12:00:00Z',
            mergedBy: null,
            mergeCommit: null,
            files: { nodes: [{ path: 'package.json' }] },
            timelineItems: { nodes: [{ actor: { login: 'acme-reviewer' } }] },
          },
        ],
      },
    },
  },
};

describe('closedPulls', () => {
  test("lists merged and closed pull requests since a time, with who closed each, whether the token's own account did, and the merge commit", async () => {
    const { context, cache, sent } = contextWith([answer(200, listed)]);
    expect(await closedPulls(context, cache, into('2025-10-01T00:00:00Z'), signal)).toEqual({
      ok: true,
      value: [
        {
          number: 31,
          url: 'https://github.com/octo/example/pull/31',
          title: 'Bump minimatch to 3.1.2',
          state: 'merged',
          closedAt: new Date('2026-01-01T12:00:00Z'),
          closedBy: 'acme-maintainer',
          mergeCommit: 'c'.repeat(40),
          paths: ['package.json', 'yarn.lock'],
        },
        {
          number: 33,
          url: 'https://github.com/octo/example/pull/33',
          title: 'Bump minimatch to 3.1.1',
          state: 'closed',
          closedAt: new Date('2025-11-01T12:00:00Z'),
          closedBy: 'acme-reviewer',
          closedBySelf: true,
          paths: ['package.json'],
        },
      ],
    });
    expect(sent[0]?.body).toMatchObject({
      variables: { owner: 'octo', name: 'example', base: 'main', after: null },
    });
  });

  test('reuses one read within the minute for a reader that takes one, filtered by its time, never for a fresh reader, and keeps no failure', async () => {
    const { context, cache, sent } = contextWith([
      answer(502, { message: 'Bad gateway' }),
      answer(200, listed),
      answer(200, listed),
    ]);
    const since = '2025-12-01T00:00:00Z';
    expect((await closedPulls(context, cache, into(since), signal)).ok).toBe(false);
    expect((await closedPulls(context, cache, into(since), signal)).ok).toBe(true);
    const again = await closedPulls(context, cache, into(since), signal);
    expect(again.ok && again.value.map((pull) => pull.number)).toEqual([31]);
    expect(sent).toHaveLength(2);
    expect((await closedPulls(context, cache, into(since, true), signal)).ok).toBe(true);
    expect(sent).toHaveLength(3);
  });

  test('reads the next page until a page reaches back past the earliest close, then stops', async () => {
    const page = (cursor: string | null, updatedAt: string, number: number) => ({
      data: {
        viewer: { login: 'acme-bot' },
        repository: {
          pullRequests: {
            pageInfo: { hasNextPage: true, endCursor: cursor },
            nodes: [
              {
                ...listed.data.repository.pullRequests.nodes[1],
                number,
                url: `https://github.com/octo/example/pull/${number}`,
                closedAt: updatedAt,
                updatedAt,
              },
            ],
          },
        },
      },
    });
    const { context, cache, sent } = contextWith([
      answer(200, page('c1', '2026-01-01T00:00:00Z', 50)),
      answer(200, page('c2', '2025-12-20T00:00:00Z', 49)),
      answer(200, page('c3', '2025-11-01T00:00:00Z', 48)),
    ]);
    const read = await closedPulls(context, cache, into('2025-12-01T00:00:00Z'), signal);
    expect(read.ok && read.value.map((pull) => pull.number)).toEqual([50, 49]);
    expect(sent).toHaveLength(3);
    expect(sent[1]?.body).toMatchObject({ variables: { after: 'c1' } });
  });

  test('reads no more pages than asked, and a kept list of fewer pages never answers a reader that asks for more', async () => {
    const page = (cursor: string, number: number) => ({
      data: {
        viewer: { login: 'acme-bot' },
        repository: {
          pullRequests: {
            pageInfo: { hasNextPage: true, endCursor: cursor },
            nodes: [
              {
                ...listed.data.repository.pullRequests.nodes[1],
                number,
                closedAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z',
              },
            ],
          },
        },
      },
    });
    const answers = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => answer(200, page(`c${n}`, n)));
    const { context, cache, sent } = contextWith(answers);
    const since = '2025-12-01T00:00:00Z';
    expect((await closedPulls(context, cache, into(since, false, 3), signal)).ok).toBe(true);
    expect(sent).toHaveLength(3);
    expect((await closedPulls(context, cache, into(since, false, 3), signal)).ok).toBe(true);
    expect(sent).toHaveLength(3);
    await closedPulls(context, cache, into(since, false, 5), signal);
    expect(sent).toHaveLength(8);
  });

  test('refuses a bad repository name without a request', async () => {
    const { context, cache, sent } = contextWith([]);
    const request = { ...into('2025-01-01T00:00:00Z'), repository: 'octo/not a name' } as const;
    const read = await closedPulls(context, cache, request, signal);
    expect(read).toMatchObject({ ok: false, error: { code: 'error_github_name_invalid' } });
    expect(sent).toHaveLength(0);
  });
});

describe('patches', () => {
  test('reads each file with its patch once, and a file GitHub sends no patch for without one', async () => {
    const files = [
      { filename: 'package.json', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' },
      { filename: 'logo.png', status: 'modified' },
    ];
    const { context, cache, sent } = contextWith([answer(200, files)]);
    const expected = ok([
      { path: 'package.json', patch: '@@ -1 +1 @@\n-a\n+b' },
      { path: 'logo.png' },
    ]);
    expect(await patches(context, cache, 'octo/example', 31, signal)).toEqual(expected);
    expect(await patches(context, cache, 'octo/example', 31, signal)).toEqual(expected);
    expect(sent).toHaveLength(1);
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/repos/octo/example/pulls/31/files');
  });

  test('maps a rate limit to a failure it does not keep', async () => {
    const refused = { message: 'API rate limit exceeded for installation.' };
    const headers = {
      'content-type': 'application/json',
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': '1767225600',
    };
    const { context, cache } = contextWith([answer(403, refused, headers)]);
    const read = await patches(context, cache, 'octo/example', 31, signal);
    expect(read).toMatchObject({ ok: false, error: { code: 'error_github_rate_limited' } });
    expect(cache.patches.size).toBe(0);
  });
});

describe('keptContains', () => {
  test('asks once for a pair of commits, and asks again after a failure', async () => {
    const cache: ClosedCache = { lists: new Map(), patches: new Map(), contains: new Map() };
    const answers = [err(failed), ok(true)];
    let asked = 0;
    const ask = async () => {
      asked += 1;
      return answers.shift() ?? ok(false);
    };
    expect((await keptContains(cache, 'octo/example:a:b', ask)).ok).toBe(false);
    expect(await keptContains(cache, 'octo/example:a:b', ask)).toEqual(ok(true));
    expect(await keptContains(cache, 'octo/example:a:b', ask)).toEqual(ok(true));
    expect(asked).toBe(2);
  });
});
