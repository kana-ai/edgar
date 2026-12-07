import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { closedCache, patches } from '../../src/forge/closed';
import { openPulls } from '../../src/forge/open';
import { answer, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Builds a forge context over a fake fetcher, and an empty cache.
 * @param answers The fetcher's answers, in order.
 * @returns The context, the cache and what the fetcher received.
 */
function contextWith(answers: readonly Response[]) {
  const fake = replay(answers);
  const cache = closedCache();
  return {
    context: { environment: { GITHUB_TOKEN: new Secret('ghp_open_token') }, fetch: fake.fetch },
    cache,
    sent: fake.sent,
  };
}

/**
 * One page of open pull requests, as GitHub sends it.
 * @param numbers The pull requests' numbers.
 * @param next The next page's cursor, or null for the last page.
 * @param head The head commit of each.
 * @returns The answer.
 */
function page(numbers: readonly number[], next: string | null, head = 'a'.repeat(40)) {
  return {
    data: {
      repository: {
        isPrivate: false,
        pullRequests: {
          pageInfo: { hasNextPage: next !== null, endCursor: next },
          nodes: numbers.map((number) => ({
            number,
            url: `https://github.com/octo/example/pull/${number}`,
            title: 'Upgrade a package to clear an advisory',
            headRefName: `edgar/run-${number}`,
            headRefOid: head,
            baseRefName: 'main',
            isCrossRepository: false,
            updatedAt: '2026-01-01T00:00:00Z',
            bodyText: `Fixes the advisory. ${'x'.repeat(600)}`,
            files: { totalCount: 1, nodes: [{ path: 'requirements.txt' }] },
          })),
        },
      },
    },
  };
}

describe('openPulls', () => {
  test('lists every open pull request oldest first across pages, with its branch, the start of its description and its files, and says the list is whole', async () => {
    const { context, cache, sent } = contextWith([
      answer(200, page([610], 'c1')),
      answer(200, page([624], null)),
    ]);
    const read = await openPulls(context, cache, 'octo/example', signal);
    expect(read.ok && read.value.complete).toBe(true);
    expect(read.ok && read.value.private).toBe(false);
    expect(read.ok && read.value.pulls.map((pull) => pull.number)).toEqual([610, 624]);
    expect(read.ok && read.value.pulls[0]).toMatchObject({
      head: 'edgar/run-610',
      headSha: 'a'.repeat(40),
      base: 'main',
      fork: false,
      paths: ['requirements.txt'],
      filesCut: false,
    });
    expect(read.ok && read.value.pulls[0]?.body).toHaveLength(500);
    expect(sent[0]?.body).toMatchObject({ variables: { after: null } });
    expect(JSON.stringify(sent[0]?.body)).toContain('CREATED_AT, direction: ASC');
    expect(sent[1]?.body).toMatchObject({ variables: { after: 'c1' } });
  });

  test('stops at 10 pages and says the list is cut, never dropping the oldest', async () => {
    const answers = Array.from({ length: 10 }, (_, index) =>
      answer(200, page([index + 1], `c${index + 1}`)),
    );
    const { context, cache, sent } = contextWith(answers);
    const read = await openPulls(context, cache, 'octo/example', signal);
    expect(read.ok && read.value.complete).toBe(false);
    expect(read.ok && read.value.pulls[0]?.number).toBe(1);
    expect(sent).toHaveLength(10);
  });

  test('a list read within the minute answers again without a request', async () => {
    const { context, cache, sent } = contextWith([answer(200, page([610], null))]);
    await openPulls(context, cache, 'octo/example', signal);
    const again = await openPulls(context, cache, 'octo/example', signal);
    expect(again.ok && again.value.pulls).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  test('a push seen by the list drops the patches kept for the old head', async () => {
    const files = [{ filename: 'requirements.txt', patch: '@@ -1 +1 @@\n-av==19.0.2\n+av>19.0.2' }];
    const { context, cache, sent } = contextWith([
      answer(200, page([610], null)),
      answer(200, files),
      answer(200, files),
    ]);
    await openPulls(context, cache, 'octo/example', signal);
    await patches(context, cache, 'octo/example', 610, signal);
    cache.open.clear();
    const { context: later } = contextWith([answer(200, page([610], null, 'b'.repeat(40)))]);
    await openPulls(later, cache, 'octo/example', signal);
    await patches(context, cache, 'octo/example', 610, signal);
    expect(sent.filter((request) => request.url.includes('/files'))).toHaveLength(2);
  });

  test('says when a pull request comes from another repository and changes more files than listed', async () => {
    const answered = page([77], null);
    const [node] = answered.data.repository.pullRequests.nodes;
    const fork = {
      ...answered,
      data: {
        repository: {
          isPrivate: true,
          pullRequests: {
            ...answered.data.repository.pullRequests,
            nodes:
              node === undefined
                ? []
                : [
                    {
                      ...node,
                      isCrossRepository: true,
                      baseRefName: 'release/2',
                      files: { totalCount: 150, nodes: node.files.nodes },
                    },
                  ],
          },
        },
      },
    };
    const { context, cache } = contextWith([answer(200, fork)]);
    const read = await openPulls(context, cache, 'octo/example', signal);
    expect(read.ok && read.value.pulls[0]).toMatchObject({
      fork: true,
      base: 'release/2',
      filesCut: true,
    });
    expect(read.ok && read.value.private).toBe(true);
  });

  test('refuses a bad repository name without a request', async () => {
    const { context, cache, sent } = contextWith([]);
    const read = await openPulls(context, cache, 'octo/not a name', signal);
    expect(read).toMatchObject({ ok: false, error: { code: 'error_github_name_invalid' } });
    expect(sent).toHaveLength(0);
  });
});
