import { describe, expect, test } from 'bun:test';
import type { MountContext } from '@edgar/core';
import { github } from '../src/index';

const context: MountContext = {
  environment: { GITHUB_TOKEN: 'ghp_token' },
  fetch: async () => new Response(null),
};

describe('github', () => {
  test.each([
    [undefined, undefined],
    ['issues', undefined],
    ['dependabot', true],
  ] as const)('builds the feeder that feed = %s names', (feed, machine) => {
    const options = feed === undefined ? { repos: ['acme/api'] } : { repos: ['acme/api'], feed };
    const built = github(options).feeder?.(context);
    expect(built?.ok === true && built.value.machine).toBe(machine);
  });

  test('takes up to 25 repositories on one mount, and refuses more', () => {
    const repos = (count: number) =>
      Array.from({ length: count }, (_, index) => `acme/repo-${index}`);
    expect([
      github.definition.options.safeParse({ repos: repos(25) }).success,
      github.definition.options.safeParse({ repos: repos(26) }).success,
    ]).toEqual([true, false]);
  });

  test('takes upstream = true only on a mount that feeds Dependabot alerts, and leaves it off by default', () => {
    const parse = (options: unknown) => github.definition.options.safeParse(options);
    expect([
      parse({ feed: 'dependabot', upstream: true }).success,
      parse({ feed: 'issues', upstream: true }).success,
      parse({ feed: 'dependabot' }).data,
    ]).toEqual([true, false, { feed: 'dependabot', upstream: false, review_requests: false }]);
  });

  test('takes a review label or review requests only on a mount that feeds pull requests, and needs one there', () => {
    const parse = (options: unknown) => github.definition.options.safeParse(options).success;
    expect([
      parse({ feed: 'pulls', review_label: 'edgar-review' }),
      parse({ feed: 'pulls', review_requests: true }),
      parse({ feed: 'pulls' }),
      parse({ feed: 'issues', review_label: 'edgar-review' }),
      parse({ review_requests: true }),
    ]).toEqual([true, true, false, false, false]);
  });

  test('refuses a label on a mount that feeds Dependabot alerts', () => {
    const parsed = github.definition.options.safeParse({ feed: 'dependabot', label: 'edgar' });
    expect(parsed.success).toBe(false);
    expect(github.definition.options.safeParse({ feed: 'issues', label: 'edgar' }).success).toBe(
      true,
    );
  });
});
