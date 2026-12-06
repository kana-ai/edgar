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

  test("counts every call against its installation's quota and logs what used it when the quota runs low", async () => {
    const warned: string[] = [];
    const forge = github({ repos: ['acme/api'] }).forge?.({
      ...context,
      fetch: async () =>
        Response.json(
          { object: { sha: 'a'.repeat(40) } },
          {
            headers: {
              'x-ratelimit-limit': '5000',
              'x-ratelimit-remaining': '40',
              'x-ratelimit-reset': '1796418000',
            },
          },
        ),
      log: {
        info: () => undefined,
        warn: (message, fields) => {
          warned.push(`${message}: ${String(fields?.calls)}`);
        },
        error: () => undefined,
      },
    });
    if (forge?.ok !== true) throw new Error('no forge');
    await forge.value.head('acme/api', 'main', new AbortController().signal);
    expect(warned).toEqual(['github quota low: refs.get x1']);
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
    ]).toEqual([
      true,
      false,
      { feed: 'dependabot', upstream: false, review_requests: false, review_mentions: false },
    ]);
  });

  test('takes accepted advisories only as GitHub advisory ids, on a mount that feeds Dependabot alerts', () => {
    const parse = (options: unknown) => github.definition.options.safeParse(options).success;
    expect([
      parse({ feed: 'dependabot', accepted_advisories: ['GHSA-rf4j-j272-fj86'] }),
      parse({ feed: 'dependabot', accepted_advisories: ['CVE-2018-6188'] }),
      parse({ feed: 'dependabot', accepted_advisories: ['ghsa-rf4j-j272-fj86'] }),
      parse({ feed: 'dependabot', accepted_advisories: [] }),
      parse({ feed: 'issues', accepted_advisories: ['GHSA-rf4j-j272-fj86'] }),
    ]).toEqual([true, false, false, false, false]);
  });

  test('takes a review label, review requests, review teams or mentions only on a mount that feeds pull requests, and needs one there', () => {
    const parse = (options: unknown) => github.definition.options.safeParse(options).success;
    expect([
      parse({ feed: 'pulls', review_label: 'edgar-review' }),
      parse({ feed: 'pulls', review_requests: true }),
      parse({ feed: 'pulls', review_teams: ['platform-reviewers'] }),
      parse({ feed: 'pulls', review_mentions: true }),
      parse({ feed: 'pulls' }),
      parse({ feed: 'pulls', review_mentions: false }),
      parse({ feed: 'issues', review_label: 'edgar-review' }),
      parse({ review_requests: true }),
      parse({ review_teams: ['platform-reviewers'] }),
      parse({ review_mentions: true }),
    ]).toEqual([true, true, true, true, false, false, false, false, false, false]);
  });

  test('takes review teams by their slug, and refuses an empty list, a name with capitals or spaces, and an owner prefix', () => {
    const parse = (teams: unknown) =>
      github.definition.options.safeParse({ feed: 'pulls', review_teams: teams }).success;
    expect([
      parse(['platform-reviewers', 'web_team', 'a1']),
      parse([]),
      parse(['Platform Reviewers']),
      parse(['acme/platform-reviewers']),
      parse(['']),
    ]).toEqual([true, false, false, false, false]);
  });

  test('refuses a label on a mount that feeds Dependabot alerts', () => {
    const parsed = github.definition.options.safeParse({ feed: 'dependabot', label: 'edgar' });
    expect(parsed.success).toBe(false);
    expect(github.definition.options.safeParse({ feed: 'issues', label: 'edgar' }).success).toBe(
      true,
    );
  });
});
