import { describe, expect, test } from 'bun:test';
import { err, ok, type ProviderError } from '@edgar/core';
import type { GithubReader } from '../../src/client/github';
import { internalMerges } from '../../src/feeder/merges';

const signal = new AbortController().signal;
const repositories = ['acme/tools'];
const merged = '2026-11-20T10:00:00Z';

/**
 * Builds a pull request a Vanta test fails on.
 * @param id Its entity id.
 * @param displayName How Vanta names it.
 * @returns The entity.
 */
function pull(id: string, displayName: string) {
  return { id, displayName, responseType: 'GitHub Pull Request' };
}

/**
 * Builds one merged pull request as GitHub's issue search lists it.
 * @param repository Its repository, as owner/name.
 * @param number Its number.
 * @param title Its title.
 * @returns The search item.
 */
function found(repository: string, number: number, title: string) {
  return {
    number,
    title,
    repository_url: `https://api.github.com/repos/${repository}`,
    pull_request: { merged_at: merged },
  };
}

/** A temporary GitHub failure. */
const unavailable: ProviderError = {
  code: 'error_vanta_github_unavailable',
  kind: 'unavailable',
  message: 'GitHub did not answer.',
  fix: 'Wait.',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'github',
  operation: 'github.search',
  target: undefined,
  vendorCode: undefined,
  cause: undefined,
};

/**
 * Builds a fake GitHub that answers by path, and records what it was asked.
 * @param answers The JSON or failure of each path.
 * @returns The reader and the paths asked, with their search query.
 */
function github(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const reader: GithubReader = {
    get: async (_call, path, query) => {
      asked.push(query.has('q') ? `${path} ${query.get('q') ?? ''}` : path);
      const answer = answers[path];
      if (answer === unavailable) return err(unavailable);
      return ok({ json: answer, headers: new Headers(), bytes: 0 });
    },
  };
  return { reader, asked };
}

/** GitHub's answers when the token reads every repository of acme. */
const reach = {
  '/orgs/acme': { login: 'acme', public_repos: 3, total_private_repos: 2 },
  '/search/repositories': { total_count: 5, incomplete_results: false, items: [] },
};

describe('internalMerges', () => {
  test('takes a pull request merged under its exact title in an internal repository, without an approval, and nowhere else', async () => {
    const fake = github({
      ...reach,
      '/search/issues': {
        total_count: 2,
        incomplete_results: false,
        items: [
          found('acme/tools', 12, 'Bump the linter'),
          found('acme/tools', 13, 'Bump the linter again'),
        ],
      },
      '/repos/acme/tools/pulls/12/reviews': [{ state: 'COMMENTED' }],
    });
    const result = await internalMerges(
      fake.reader,
      repositories,
      [pull('e-1', 'Bump the linter')],
      signal,
    );
    expect(result).toEqual(ok(new Set(['e-1'])));
    expect(fake.asked).toContain(
      '/search/issues "Bump the linter" in:title is:pr is:merged user:acme',
    );
    expect(fake.asked).toContain('/search/repositories user:acme fork:true');
  });

  test.each([
    [
      'merged in another repository too',
      [found('acme/tools', 12, 'Fix it'), found('acme/api', 40, 'Fix it')],
      [{ state: 'COMMENTED' }],
    ],
    ['approved', [found('acme/tools', 12, 'Fix it')], [{ state: 'APPROVED' }]],
    ['merged nowhere GitHub shows', [], []],
  ])('leaves a pull request in the test when it was %s', async (_case, items, reviews) => {
    const fake = github({
      ...reach,
      '/search/issues': { total_count: items.length, incomplete_results: false, items },
      '/repos/acme/tools/pulls/12/reviews': reviews,
    });
    const result = await internalMerges(fake.reader, repositories, [pull('e-1', 'Fix it')], signal);
    expect(result).toEqual(ok(new Set()));
  });

  test.each([
    ['on every repository', 'all', 'acme', 1],
    ['on chosen repositories', 'selected', 'acme', 0],
    ['for another owner', 'all', 'other', 0],
  ])(
    'reads an App installation %s as seeing them all or not, when GitHub hides the private count',
    async (_case, selection, login, taken) => {
      const fake = github({
        '/orgs/acme': { login: 'acme', public_repos: 0, total_private_repos: null },
        '/installation/repositories': {
          total_count: 5,
          repository_selection: selection,
          repositories: [{ owner: { login } }],
        },
        '/search/issues': {
          total_count: 1,
          incomplete_results: false,
          items: [found('acme/tools', 12, 'Fix it')],
        },
        '/repos/acme/tools/pulls/12/reviews': [],
      });
      const result = await internalMerges(
        fake.reader,
        repositories,
        [pull('e-1', 'Fix it')],
        signal,
      );
      expect(result).toEqual(ok(new Set(taken === 1 ? ['e-1'] : [])));
    },
  );

  test('takes no title when the token may not see every repository of the owner, nor more failing items than merges', async () => {
    const hidden = github({
      '/orgs/acme': { login: 'acme', public_repos: 3 },
      '/search/repositories': { total_count: 3, incomplete_results: false, items: [] },
    });
    const twice = github({
      ...reach,
      '/search/issues': {
        total_count: 1,
        incomplete_results: false,
        items: [found('acme/tools', 12, 'Fix it')],
      },
      '/repos/acme/tools/pulls/12/reviews': [],
    });
    const entities = [pull('e-1', 'Fix it'), pull('e-2', 'Fix it')];
    expect(await internalMerges(hidden.reader, repositories, entities, signal)).toEqual(
      ok(new Set()),
    );
    expect(hidden.asked.some((path) => path.startsWith('/search/issues'))).toBe(false);
    expect(await internalMerges(twice.reader, repositories, entities, signal)).toEqual(
      ok(new Set()),
    );
  });

  test('reads a pull request Vanta names as owner/name#number in an internal repository directly', async () => {
    const fake = github({
      '/repos/acme/tools/pulls/12': { merged_at: merged },
      '/repos/acme/tools/pulls/12/reviews': [],
      '/repos/acme/tools/pulls/13': { merged_at: null },
    });
    const entities = [
      pull('e-1', 'acme/tools#12'),
      pull('e-2', 'acme/tools#13'),
      pull('e-3', 'acme/api#3'),
      { id: 'e-4', displayName: 'acme/tools', responseType: 'Repository' },
    ];
    const result = await internalMerges(fake.reader, repositories, entities, signal);
    expect(result).toEqual(ok(new Set(['e-1'])));
    expect(fake.asked).toEqual([
      '/repos/acme/tools/pulls/12',
      '/repos/acme/tools/pulls/12/reviews',
      '/repos/acme/tools/pulls/13',
    ]);
  });

  test('returns a failure of GitHub, so the sweep asks again', async () => {
    const fake = github({ ...reach, '/search/issues': unavailable });
    const result = await internalMerges(fake.reader, repositories, [pull('e-1', 'Fix it')], signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_vanta_github_unavailable' } });
  });
});
