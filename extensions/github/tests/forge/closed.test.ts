import { ok, Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { closedPulls, patches, type ClosedCache } from '../../src/forge/closed';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Builds a forge context over a fake fetcher, and an empty cache.
 * @param answers The fetcher's answers, in order.
 * @returns The context, the cache and what the fetcher received.
 */
function contextWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const cache: ClosedCache = { lists: new Map(), patches: new Map() };
  return {
    context: { environment: { GITHUB_TOKEN: new Secret('ghp_closed_token') }, fetch: fake.fetch },
    cache,
    sent: fake.sent,
  };
}

/** The GraphQL answer listing one merged and one closed pull request, as GitHub sends it. */
const listed = {
  data: {
    repository: {
      pullRequests: {
        nodes: [
          {
            number: 31,
            url: 'https://github.com/octo/example/pull/31',
            title: 'Bump minimatch to 3.1.2',
            merged: true,
            closedAt: '2026-01-01T12:00:00Z',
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
  test('lists merged and closed pull requests since a time, with who closed each and the merge commit', async () => {
    const { context, cache, sent } = contextWith([answer(200, listed)]);
    const since = new Date('2025-10-01T00:00:00Z');
    expect(await closedPulls(context, cache, 'octo/example', since, signal)).toEqual({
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
          paths: ['package.json'],
        },
      ],
    });
    expect(sent[0]?.body).toMatchObject({ variables: { owner: 'octo', name: 'example' } });
  });

  test('reuses one read within the minute, filtered by the later time, and keeps no failure', async () => {
    const { context, cache, sent } = contextWith([
      answer(502, { message: 'Bad gateway' }),
      answer(200, listed),
    ]);
    const since = new Date('2025-12-01T00:00:00Z');
    expect((await closedPulls(context, cache, 'octo/example', since, signal)).ok).toBe(false);
    expect((await closedPulls(context, cache, 'octo/example', since, signal)).ok).toBe(true);
    const again = await closedPulls(context, cache, 'octo/example', since, signal);
    expect(again.ok && again.value.map((pull) => pull.number)).toEqual([31]);
    expect(sent).toHaveLength(2);
  });

  test('refuses a bad repository name without a request', async () => {
    const { context, cache, sent } = contextWith([]);
    const read = await closedPulls(context, cache, 'not a repository', new Date(0), signal);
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
