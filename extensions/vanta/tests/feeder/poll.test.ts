import { describe, expect, test } from 'bun:test';
import { err, feedPosition, ok, type ProviderError } from '@edgar/core';
import { z } from 'zod';
import type { GithubReader } from '../../src/client/github';
import type { Answer } from '../../src/client/rest';
import type { Session } from '../../src/client/token';
import { entityLimit } from '../../src/feeder/items';
import {
  overlapMilliseconds,
  pageSize,
  vantaFeeder,
  type VantaFeedContext,
} from '../../src/feeder/poll';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T10:00:00Z');

/**
 * Builds one test as Vanta's documented list example shows it, with made-up names.
 * @param extra Fields to override.
 * @returns The test as Vanta sends it.
 */
function vantaTest(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'aws-account-access-removed-on-termination',
    name: 'AWS accounts deprovisioned when personnel leave',
    lastTestRunDate: '2026-11-28T09:17:38.463Z',
    latestFlipDate: '2026-11-28T09:00:00.000Z',
    description: 'Verifies that AWS accounts linked to removed users are removed.\n',
    failureDescription:
      'Some AWS accounts associated with terminated personnel have not been deactivated.',
    remediationDescription: 'Remove all accounts listed from AWS.\n',
    version: { major: 0, minor: 0 },
    category: 'Account security',
    integrations: ['aws'],
    status: 'NEEDS_ATTENTION',
    deactivatedStatusInfo: { isDeactivated: false, deactivatedReason: null, lastUpdatedDate: null },
    remediationStatusInfo: {
      status: 'OVERDUE',
      soonestRemediateByDate: '2026-12-01T00:00:00.000Z',
      itemCount: 1,
    },
    owner: null,
    ...extra,
  };
}

/**
 * Wraps tests in Vanta's documented page shape.
 * @param data The tests.
 * @param endCursor The cursor of the next page, or null on the last page.
 * @returns The page body.
 */
function page(data: readonly unknown[], endCursor: string | null = null) {
  return {
    results: {
      pageInfo: {
        hasNextPage: endCursor !== null,
        hasPreviousPage: false,
        endCursor,
        startCursor: 'YXJyYXljb25uZWN0aW9uOjA=',
      },
      data,
    },
  };
}

/** Vanta's documented page of failing entities, with a made-up account. */
const entities = page([
  {
    id: '65fc81a3359c8508c9af880f',
    entityStatus: 'FAILING',
    displayName: 'account-123456789012',
    responseType: 'AWS account',
    deactivatedReason: null,
    lastUpdatedDate: '2026-11-28T09:17:38.463Z',
    createdDate: '2026-11-28T09:17:38.463Z',
  },
]);

/**
 * Tells a queued failure from a queued body.
 * @param value The queued value.
 * @returns True for a provider error.
 */
function isFailure(value: unknown): value is ProviderError {
  return typeof value === 'object' && value !== null && 'provider' in value;
}

/** The path of Vanta's list of vulnerabilities, and that of its assets. */
const vulnerabilities = '/v1/vulnerabilities';
const assets = '/v1/vulnerable-assets';

/** A Vanta account with no vulnerabilities. */
const nowhere = { [vulnerabilities]: page([]), [assets]: page([]) };

/** What Vanta answers a read by id of a vulnerability or an asset it does not know. */
const unknown: ProviderError = {
  code: 'error_vanta_not_found',
  kind: 'not_found',
  message: 'not found',
  fix: 'none',
  retry: 'permanent',
  progress: 'refused',
  provider: 'vanta',
  operation: 'vulnerabilities.get',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/**
 * Polls once with the given answers.
 * @param answers The bodies or failures, in order.
 * @param position The saved position.
 * @param mount The mount's routing and internal repositories, if any.
 * @param places What the lists of vulnerabilities and assets answer, by path; empty pages when left out.
 * @returns The result and the paths and queries sent.
 */
async function poll(
  answers: readonly unknown[],
  position: unknown = null,
  mount: Pick<
    VantaFeedContext,
    'placement' | 'internalRepositories' | 'internalPulls' | 'github' | 'upstream' | 'log'
  > = {},
  places: Readonly<Record<string, unknown>> = nowhere,
) {
  const queries: string[] = [];
  const posts: { path: string; body: unknown }[] = [];
  const queue = [...answers];
  const reader: Session = {
    get: async (_call, path, query) => {
      queries.push(`${path}?${query.toString()}`);
      const byId = path.startsWith(`${vulnerabilities}/`) || path.startsWith(`${assets}/`);
      const next = path in places ? places[path] : byId ? unknown : queue.shift();
      if (isFailure(next)) return err(next);
      const answer: Answer = { json: next, headers: new Headers(), bytes: 0 };
      return ok(answer);
    },
    post: async (_call, path, body) => {
      posts.push({ path, body });
      return ok({ json: undefined, headers: new Headers(), bytes: 0 });
    },
  };
  const saved = position === null ? null : feedPosition.parse(JSON.stringify(position));
  const result = await vantaFeeder({ session: reader, now: () => now, ...mount }).poll(
    saved,
    signal,
  );
  return { result, queries, posts };
}

const Position = z.object({
  since: z.string().nullable(),
  started: z.string().nullable(),
  cursor: z.string().nullable(),
});

const since = '2026-11-28T08:00:00.000Z';

/** A later sweep's position, which reads failing resources. */
const fresh = { since, started: null, cursor: null };

/**
 * Builds one failing resource with a display name.
 * @param displayName Its name.
 * @returns The resource as Vanta sends it.
 */
function entityOf(displayName: string) {
  return {
    id: `id-${displayName}`,
    entityStatus: 'FAILING',
    displayName,
    responseType: 'Repository',
  };
}

describe('vantaFeeder', () => {
  test('takes every failing test as history in the first sweep, without reading resources', async () => {
    const passing = vantaTest({ id: 'mfa-on-accounts', status: 'OK' });
    const { result, queries } = await poll([page([vantaTest(), passing])]);
    expect(queries).toEqual([`/v1/tests?pageSize=${pageSize}`]);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toHaveLength(1);
    expect(result.value.items[0]).toMatchObject({
      upstreamId: 'aws-account-access-removed-on-termination',
      version: '2026-11-28T09:00:00.000Z',
      author: { id: 'finding:vanta' },
      labels: ['compliance'],
      url: 'https://app.vanta.com/tests/aws-account-access-removed-on-termination',
      state: 'open',
    });
    expect(result.value.complete).toBe(true);
    expect(Position.parse(JSON.parse(result.value.next))).toEqual({
      since: new Date(now - overlapMilliseconds).toISOString(),
      started: null,
      cursor: null,
    });
  });

  test('names the findings of a test only when every resource failing it was read, each without its tag', async () => {
    const at = { since, started: null, cursor: null };
    const image = {
      ...entityOf('registry.example.com/acme/api:1.2'),
      responseType: 'Container image',
    };
    const { result: read } = await poll([page([vantaTest()]), page([image])], at);
    const { result: more } = await poll([page([vantaTest()]), page([image], 'next-page')], at);
    const { result: history } = await poll([page([vantaTest()])]);
    if (!read.ok || !more.ok || !history.ok) throw new Error('a poll failed');
    expect(read.value.items[0]?.findings).toEqual([
      'aws-account-access-removed-on-termination|registry.example.com/acme/api',
    ]);
    expect(more.value.items[0]?.findings).toBeUndefined();
    expect(history.value.items[0]?.findings).toBeUndefined();
  });

  test('fences the remediation text and the failing resources as data in a later sweep', async () => {
    const { result, queries } = await poll([page([vantaTest()]), entities], {
      since,
      started: null,
      cursor: null,
    });
    expect(queries[1]).toBe(
      '/v1/tests/aws-account-access-removed-on-termination/entities?entityStatus=FAILING&pageSize=100',
    );
    if (!result.ok) throw new Error(result.error.code);
    const body = result.value.items[0]?.body ?? '';
    expect(body.match(/<<<data-/g)).toHaveLength(4);
    expect(body).toContain('Remove all accounts listed from AWS.');
    expect(body).toContain('- account-123456789012 (AWS account)');
    expect(result.value.items[0]?.findings).toEqual([
      'aws-account-access-removed-on-termination|account-123456789012',
    ]);
    expect(body).toContain(
      'Status NEEDS_ATTENTION, remediation OVERDUE, remediate by 2026-12-01T00:00:00.000Z.',
    );
  });

  test('is machine-written, so a feeder entry may trust its tests', () => {
    const answer: Answer = { json: null, headers: new Headers(), bytes: 0 };
    const reader: Session = { get: async () => ok(answer), post: async () => ok(answer) };
    expect(vantaFeeder({ session: reader, now: () => now }).machine).toBe(true);
  });

  test('labels a test with the projects its failing resources map to, and with the default project', async () => {
    const images = page([
      { ...entityOf('registry/images/payments'), responseType: 'Container image' },
      entityOf('acme/web'),
    ]);
    const placement = { places: { payments: 'api' }, defaultProject: 'infra' };
    const { result } = await poll([page([vantaTest()]), images], fresh, { placement });
    expect(result.ok && result.value.items.map((item) => item.labels)).toEqual([
      ['compliance', 'svc:api', 'svc:web', 'default:infra'],
    ]);
  });

  test('labels a test whose resources were not read with the default project only', async () => {
    const { result } = await poll([page([vantaTest()])], null, {
      placement: { places: {}, defaultProject: 'infra' },
    });
    expect(result.ok && result.value.items.map((item) => item.labels)).toEqual([
      ['compliance', 'default:infra'],
    ]);
  });

  test('leaves resources of internal repositories out, and raises no test that fails only on them', async () => {
    const internalRepositories = ['Acme/Tools'];
    const mixed = page([entityOf('acme/tools#12 Bump a library'), entityOf('acme/tools-web#3')]);
    const only = page([entityOf('acme/tools'), entityOf('acme/tools#7')]);
    const kept = await poll([page([vantaTest()]), mixed], fresh, { internalRepositories });
    const dropped = await poll([page([vantaTest()]), only], fresh, { internalRepositories });
    expect([
      kept.result.ok && kept.result.value.items.map((item) => item.body.includes('acme/tools#12')),
      kept.result.ok &&
        kept.result.value.items.map((item) => item.body.includes('acme/tools-web#3')),
      dropped.result.ok && dropped.result.value.items.length,
    ]).toEqual([[false], [true], 0]);
  });

  test('archives a test that passes again, and skips one that flipped before the sweep', async () => {
    const fixed = vantaTest({ status: 'OK', latestFlipDate: '2026-11-28T09:30:00.000Z' });
    const old = vantaTest({
      id: 'old-test',
      status: 'OK',
      latestFlipDate: '2026-11-01T00:00:00.000Z',
    });
    const running = vantaTest({ id: 'running-test', status: 'IN_PROGRESS' });
    const { result, queries } = await poll([page([fixed, old, running])], {
      since,
      started: null,
      cursor: null,
    });
    expect(queries).toHaveLength(1);
    if (!result.ok) throw new Error(result.error.code);
    expect(
      result.value.items.map((item) => [String(item.upstreamId), item.state, item.version]),
    ).toEqual([
      ['aws-account-access-removed-on-termination', 'closed', '2026-11-28T09:30:00.000Z'],
    ]);
  });

  test('pages through a sweep, keeping when it began, then moves the bound', async () => {
    const first = await poll([page([], 'Y3Vyc29yOjE=')], { since, started: null, cursor: null });
    if (!first.result.ok) throw new Error(first.result.error.code);
    expect(first.result.value.complete).toBe(false);
    const middle = Position.parse(JSON.parse(first.result.value.next));
    expect(middle).toEqual({ since, started: new Date(now).toISOString(), cursor: 'Y3Vyc29yOjE=' });
    const second = await poll([page([])], middle);
    expect(second.queries).toEqual([`/v1/tests?pageSize=${pageSize}&pageCursor=Y3Vyc29yOjE%3D`]);
    if (!second.result.ok) throw new Error(second.result.error.code);
    expect(second.result.value.complete).toBe(true);
    expect(Position.parse(JSON.parse(second.result.value.next)).since).toBe(
      new Date(now - overlapMilliseconds).toISOString(),
    );
  });

  test('ends the sweep when Vanta repeats the cursor it was given', async () => {
    const { result } = await poll([page([], 'Y3Vyc29yOjE=')], {
      since,
      started: since,
      cursor: 'Y3Vyc29yOjE=',
    });
    expect(result.ok && result.value.complete).toBe(true);
  });

  test('reads the failing resources of at most a bounded number of tests per poll', async () => {
    const failing = Array.from({ length: entityLimit + 2 }, (_unused, index) =>
      vantaTest({ id: `test-${index}` }),
    );
    const answers = [page(failing), ...Array.from({ length: entityLimit }, () => entities)];
    const { result, queries } = await poll(answers, { since, started: null, cursor: null });
    expect(queries.filter((query) => query.includes('/entities?'))).toHaveLength(entityLimit);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toHaveLength(entityLimit + 2);
    expect(result.value.items.at(-1)?.body).toContain('Not read in this poll');
  });

  test('skips a test that does not parse', async () => {
    const { result } = await poll([page([{ id: 7 }, vantaTest()])]);
    expect(result.ok && result.value.items).toHaveLength(1);
  });

  test.each([
    ['a test list of the wrong shape', [{ data: [] }]],
    ['an entity list of the wrong shape', [page([vantaTest()]), { results: 'none' }]],
  ])('maps %s to a bad answer', async (_case, answers) => {
    const { result } = await poll(answers, { since, started: null, cursor: null });
    expect(result).toMatchObject({ ok: false, error: { code: 'error_vanta_bad_answer' } });
  });

  test('passes a session failure through', async () => {
    const limited: ProviderError = {
      code: 'error_vanta_rate_limited',
      kind: 'rate_limited',
      message: 'limited',
      fix: 'wait',
      retry: 'temporary',
      progress: 'refused',
      provider: 'vanta',
      operation: 'tests.entities',
      vendorCode: undefined,
      target: 'aws-account-access-removed-on-termination',
      cause: undefined,
    };
    const { result } = await poll([page([vantaTest()]), limited], {
      since,
      started: null,
      cursor: null,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_rate_limited', retry: 'temporary' },
    });
  });

  test('starts over from a position it did not write as from no position', async () => {
    const seen = ({ result, queries }: Awaited<ReturnType<typeof poll>>) =>
      JSON.stringify([result, queries.map((query) => query.split('?')[0])]).replaceAll(
        /data-[0-9a-f]{32}/g,
        'fence',
      );
    const fresh = await poll([page([vantaTest()])]);
    const unread = await poll([page([vantaTest()])], {
      since: 'yesterday',
      started: null,
      cursor: null,
    });
    expect(fresh.result.ok).toBe(true);
    expect(seen(unread)).toBe(seen(fresh));
  });

  test('deactivates the pull requests of a listed test merged in an internal repository without an approval, and files only the rest', async () => {
    const reviews = vantaTest({ id: 'github-pr-approvals', name: 'Code changes are approved' });
    const own = {
      id: 'e-own',
      displayName: 'Bump the linter',
      responseType: 'GitHub Pull Request',
    };
    const other = {
      id: 'e-other',
      displayName: 'Ship the login page',
      responseType: 'GitHub Pull Request',
    };
    const asked: string[] = [];
    const github: GithubReader = {
      get: async (_call, path, query) => {
        asked.push(path);
        const title = query.get('q') ?? '';
        const items = title.startsWith('"Bump the linter"')
          ? [
              {
                number: 12,
                title: 'Bump the linter',
                repository_url: 'https://api.github.com/repos/acme/tools',
              },
            ]
          : [];
        const answers: Record<string, unknown> = {
          '/orgs/acme': { public_repos: 1, total_private_repos: 1 },
          '/search/repositories': { total_count: 2, incomplete_results: false, items: [] },
          '/search/issues': { total_count: items.length, incomplete_results: false, items },
          '/repos/acme/tools/pulls/12/reviews': [],
        };
        return ok({ json: answers[path], headers: new Headers(), bytes: 0 });
      },
    };
    const mount = {
      internalRepositories: ['acme/tools'],
      internalPulls: {
        tests: ['github-pr-approvals'],
        reason: 'Internal tooling, merged without review by design.',
      },
      github,
      upstream: true,
    };
    const mixed = await poll([page([reviews]), page([own, other])], fresh, mount);
    const only = await poll([page([reviews]), page([own])], fresh, mount);
    const unlisted = await poll([page([vantaTest()]), page([own])], fresh, mount);
    if (!mixed.result.ok || !only.result.ok || !unlisted.result.ok)
      throw new Error('a poll failed');
    expect(mixed.posts).toEqual([
      {
        path: '/v1/tests/github-pr-approvals/entities/e-own/deactivate',
        body: { deactivateReason: 'Internal tooling, merged without review by design.' },
      },
    ]);
    const body = mixed.result.value.items[0]?.body ?? '';
    expect(body).toContain('Ship the login page');
    expect(body).not.toContain('Bump the linter');
    expect(only.posts).toHaveLength(1);
    expect(only.result.value.items).toEqual([]);
    expect(unlisted.posts).toEqual([]);
    expect(unlisted.result.value.items).toHaveLength(1);
  });

  test('asks again on the next poll when GitHub fails for now, and files the test as before when it fails for good', async () => {
    const reviews = vantaTest({ id: 'github-pr-approvals' });
    const own = { id: 'e-own', displayName: 'acme/tools#12', responseType: 'Pull request' };
    const failure = (retry: 'temporary' | 'permanent'): GithubReader => ({
      get: async (call) =>
        err({
          code:
            retry === 'temporary'
              ? 'error_vanta_github_unavailable'
              : 'error_vanta_github_unauthenticated',
          kind: retry === 'temporary' ? 'unavailable' : 'unauthenticated',
          message: 'GitHub failed.',
          fix: 'Wait.',
          retry,
          progress: 'refused',
          provider: 'github',
          operation: call.operation,
          target: call.target,
          vendorCode: undefined,
          cause: undefined,
        }),
    });
    const warned: string[] = [];
    const log = {
      info: () => undefined,
      warn: (line: string) => {
        warned.push(line);
      },
      error: () => undefined,
    };
    const mount = (retry: 'temporary' | 'permanent') => ({
      internalRepositories: ['acme/tools'],
      internalPulls: { tests: ['github-pr-approvals'], reason: 'Internal tooling.' },
      github: failure(retry),
      upstream: true,
      log,
    });
    const later = await poll([page([reviews]), page([own])], fresh, mount('temporary'));
    const never = await poll([page([reviews]), page([own])], fresh, mount('permanent'));
    expect(later.result).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_github_unavailable' },
    });
    expect(never.result).toMatchObject({ ok: true });
    expect(never.posts).toEqual([]);
    expect(warned).toHaveLength(1);
  });
});
