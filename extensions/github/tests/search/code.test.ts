import { Secret, type ToolCallContext } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { scopeOf, searchCode, searchQuery, type SearchContext } from '../../src/search/code';
import { answer, fixture, replay } from '../fixtures/replay';

const call: ToolCallContext = { signal: new AbortController().signal };

const projects = [
  { project: 'api', repository: 'octo/api', forge: undefined },
  { project: 'web', repository: 'octo/web', forge: 'github' },
  { project: 'web', repository: 'octo/assets', forge: undefined },
  { project: 'docs', repository: 'octo/api', forge: undefined },
  { project: 'oss', repository: 'octo/oss', forge: 'oss' },
];

/**
 * Builds a search mount over a fake fetcher.
 * @param answers The fetcher's answers, in order.
 * @returns The mount's context and what the fetcher received.
 */
function mountWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  const context: SearchContext = {
    mountId: 'github',
    options: { repos: ['octo/issues'] },
    environment: { GITHUB_TOKEN: new Secret('ghp_search_token_never_logged') },
    fetch: fake.fetch,
    projects,
  };
  return { context, sent: fake.sent };
}

/**
 * Reads the query GitHub was sent.
 * @param url The request's URL.
 * @returns The `q` parameter.
 */
function sentQuery(url: string | undefined): string | null {
  return new URL(url ?? 'https://example.com').searchParams.get('q');
}

describe('scopeOf and searchQuery', () => {
  test("covers the mount's own repositories and the projects' repositories it serves, each once with its projects, and never another forge's", () => {
    const scope = scopeOf({ mountId: 'github', options: { repos: ['octo/issues'] }, projects });
    expect([...scope.values()]).toEqual([
      { repository: 'octo/issues', projects: [] },
      { repository: 'octo/api', projects: ['api', 'docs'] },
      { repository: 'octo/web', projects: ['web'] },
      { repository: 'octo/assets', projects: ['web'] },
    ]);
  });

  test('puts one repo: qualifier per repository after the text', () => {
    expect(searchQuery('store stats failed', ['octo/api', 'octo/web'])).toBe(
      'store stats failed repo:octo/api repo:octo/web',
    );
  });
});

describe('search_code', () => {
  test('searches only the workspace repositories and answers each hit with the projects of its repository', async () => {
    const { context, sent } = mountWith([await fixture('search/found')]);
    const ran = await searchCode().run({ query: 'store stats failed' }, context, call);
    expect(sentQuery(sent[0]?.url)).toBe(
      'store stats failed repo:octo/issues repo:octo/api repo:octo/web repo:octo/assets',
    );
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/search/code');
    expect(ran).toEqual({
      ok: true,
      value: {
        status: 'found',
        total: 2,
        hits: [
          { repository: 'octo/api', path: 'src/stats/ingest.go', projects: ['api', 'docs'] },
          { repository: 'Octo/Web', path: 'app/stats.ts', projects: ['web'] },
        ],
      },
    });
  });

  test('keeps every repo: qualifier when the text holds a # or an &, which would end the query in a bare URL', async () => {
    const { context, sent } = mountWith([await fixture('search/found')]);
    await searchCode().run({ query: 'issue #12 & retry' }, context, call);
    expect(sentQuery(sent[0]?.url)).toBe(
      'issue #12 & retry repo:octo/issues repo:octo/api repo:octo/web repo:octo/assets',
    );
  });

  test.each([
    'foo repo:acme/other',
    'foo REPO:acme/other',
    'foo org:acme',
    '(foo OR bar) user:acme',
    '-repo:octo/api x',
  ])('refuses the qualifier in %p and sends nothing', async (query) => {
    const { context, sent } = mountWith([]);
    const ran = await searchCode().run({ query }, context, call);
    expect(ran).toMatchObject({ ok: true, value: { status: 'invalid' } });
    expect(sent).toEqual([]);
  });

  test('answers unavailable and sends nothing when the workspace names no repository', async () => {
    const { context, sent } = mountWith([]);
    const bare = { ...context, options: {}, projects: [] };
    const ran = await searchCode().run({ query: 'x' }, bare, call);
    expect(ran).toMatchObject({ ok: true, value: { status: 'unavailable' } });
    expect(sent).toEqual([]);
  });

  test.each([
    [401, 'unavailable', { message: 'Bad credentials' }],
    [403, 'unavailable', { message: 'Resource not accessible by integration' }],
    [422, 'invalid', { message: 'Validation Failed', errors: [{ code: 'invalid' }] }],
  ])('maps a %i to %s, never a failure', async (status, mapped, body) => {
    const { context } = mountWith([answer(status, body)]);
    const ran = await searchCode().run({ query: 'x' }, context, call);
    expect(ran).toMatchObject({ ok: true, value: { status: mapped } });
  });

  test("answers GitHub's own rate limit with when to try again, and sends nothing until then", async () => {
    const headers = { 'retry-after': '30' };
    const { context, sent } = mountWith([answer(403, { message: 'limit' }, headers)]);
    const tool = searchCode();
    const first = await tool.run({ query: 'a' }, context, call);
    const second = await tool.run({ query: 'b' }, context, call);
    expect(first).toMatchObject({
      ok: true,
      value: { status: 'rate_limited', retryInSeconds: 30 },
    });
    expect(second).toMatchObject({ ok: true, value: { status: 'rate_limited' } });
    expect(sent).toHaveLength(1);
  });

  test('sends at most ten searches a minute, then says how long to wait, and has room again after the minute', async () => {
    const clock = { now: 1_000_000 };
    const found = () => answer(200, { total_count: 0, incomplete_results: false, items: [] });
    const { context, sent } = mountWith(Array.from({ length: 11 }, found));
    const tool = searchCode(() => clock.now);
    for (let index = 0; index < 10; index += 1) {
      clock.now += 1000;
      await tool.run({ query: `q${index}` }, context, call);
    }
    const eleventh = await tool.run({ query: 'q10' }, context, call);
    expect(eleventh).toMatchObject({
      ok: true,
      value: { status: 'rate_limited', retryInSeconds: 51 },
    });
    expect(sent).toHaveLength(10);
    clock.now += 51_000;
    const later = await tool.run({ query: 'q10' }, context, call);
    expect(later).toMatchObject({ ok: true, value: { status: 'found' } });
    expect(sent).toHaveLength(11);
  });

  test('answers a query it searched before from what it kept, without asking GitHub again', async () => {
    const { context, sent } = mountWith([await fixture('search/found')]);
    const tool = searchCode();
    const first = await tool.run({ query: 'store stats failed' }, context, call);
    const again = await tool.run({ query: '  store stats failed ' }, context, call);
    expect(again).toEqual(first);
    expect(sent).toHaveLength(1);
  });

  test('asks GitHub again once a kept answer is ten minutes old', async () => {
    const clock = { now: 1_000_000 };
    const { context, sent } = mountWith([
      await fixture('search/found'),
      await fixture('search/found'),
    ]);
    const tool = searchCode(() => clock.now);
    await tool.run({ query: 'store stats failed' }, context, call);
    clock.now += 599_000;
    await tool.run({ query: 'store stats failed' }, context, call);
    expect(sent).toHaveLength(1);
    clock.now += 1000;
    await tool.run({ query: 'store stats failed' }, context, call);
    expect(sent).toHaveLength(2);
  });

  test('never keeps an answer with no hits, and says no hits is not proof the code is absent', async () => {
    const empty = () => answer(200, { total_count: 0, incomplete_results: false, items: [] });
    const { context, sent } = mountWith([empty(), await fixture('search/found')]);
    const tool = searchCode();
    const first = await tool.run({ query: 'buildImage' }, context, call);
    expect(first).toMatchObject({ ok: true, value: { status: 'found', hits: [] } });
    expect(JSON.stringify(first)).toContain('No hits is not proof the code is absent');
    const again = await tool.run({ query: 'buildImage' }, context, call);
    expect(sent).toHaveLength(2);
    expect(again).toMatchObject({ ok: true, value: { total: 2 } });
  });

  test('passes any other failure through as a failure', async () => {
    const { context } = mountWith([answer(503, { message: 'unavailable' })]);
    const ran = await searchCode().run({ query: 'x' }, context, call);
    expect(ran).toMatchObject({ ok: false, error: { code: 'error_github_unavailable' } });
  });
});
