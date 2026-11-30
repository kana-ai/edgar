import { describe, expect, test } from 'bun:test';
import type { NoticeContext, NoticePull, RepositoryName } from '@edgar/core';
import { footer } from '../../src/format/markup';

/**
 * Builds an open pull request of a run.
 * @param repository The repository, as owner/name.
 * @param number The pull request's number.
 * @returns The pull request.
 */
function pull(repository: RepositoryName, number: number): NoticePull {
  return {
    repository,
    number,
    url: `https://github.com/${repository}/pull/${number}`,
    title: 'unused',
  };
}

const run = 'https://edgar.example.com/runs/00000000-0000-4000-8000-000000000412';
const first = pull('acme/web', 13);
const second = pull('acme/api', 14);

describe('footer', () => {
  test.each<[string, NoticeContext | undefined, readonly NoticePull[], string]>([
    ['nothing known', undefined, [], ''],
    ['an empty context', {}, [], ''],
    ['the run only', { run }, [], `<${run}|Run>`],
    [
      'every open pull request in order, then the run',
      { run, pulls: [first, second] },
      [],
      `<${first.url}|acme/web#13> · <${second.url}|acme/api#14> · <${run}|Run>`,
    ],
    [
      'no pull request the message already shows',
      { run, pulls: [first, second] },
      [first],
      `<${second.url}|acme/api#14> · <${run}|Run>`,
    ],
    ['pull requests with no run', { pulls: [first] }, [], `<${first.url}|acme/web#13>`],
  ])('names only what is known, never EDGAR: %s', (_case, context, shown, line) => {
    expect(footer(context, shown)).toBe(line);
  });

  test('escapes the repository name', () => {
    expect(footer({ pulls: [pull('acme/a&b', 1)] }, [])).toBe(
      '<https://github.com/acme/a&b/pull/1|acme/a&amp;b#1>',
    );
  });
});
