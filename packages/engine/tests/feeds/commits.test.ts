import {
  err,
  feedPosition,
  ok,
  untrusted,
  upstreamId,
  type FeedItem,
  type Forge,
  type ProviderError,
} from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import {
  commitChecksOf,
  commitGaps,
  heldBack,
  holdersOf,
  type CommitChecks,
  type CommitVerdict,
} from '../../src/feeds/commits';
import type { Routing } from '../../src/feeds/routes';

const feed = { created_at: new Date('2026-01-01T00:00:00.000Z') };

const signal = new AbortController().signal;

const routing: Routing = {
  projects: [
    {
      name: 'api',
      names: ['api'],
      repositories: [{ forge: 'github', name: 'acme/api', branch: 'main' }],
    },
    {
      name: 'deploy',
      names: ['deploy'],
      repositories: [{ forge: 'github', name: 'acme/deploy', branch: 'main' }],
    },
    {
      name: 'workers',
      names: ['workers'],
      repositories: [{ forge: 'github', name: 'acme/workers', branch: 'main' }],
    },
  ],
  defaultProject: 'api',
};

const unavailable: ProviderError = {
  code: 'error_test_unavailable',
  kind: 'unavailable',
  message: 'the forge did not answer',
  fix: 'try again',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'forge',
  operation: 'repos.commits.get',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/**
 * Builds a log incident shaped like a cache flush error from a VM: no service label any project answers to, and the build commit in its text.
 * @param id The item's id.
 * @param overrides Fields to change.
 * @param commit The build commit it names, or null for none.
 * @returns The item.
 */
function incident(
  id: string,
  overrides: Partial<FeedItem> = {},
  commit: string | null = '3f2a9c1',
): FeedItem {
  return {
    upstreamId: upstreamId.parse(id),
    version: '2026-12-04T03:50:00.000Z',
    author: { id: 'logs:google-cloud-logging', email: undefined },
    title: untrusted('Cloud Logging · gce_instance: cache flush failed'),
    body: untrusted('cache flush failed | git: 3f2a9c1'),
    labels: ['incident', 'error', 'svc:gce_instance'],
    url: '',
    state: 'open',
    ...(commit === null ? {} : { commit }),
    ...overrides,
  };
}

const limited: ProviderError = {
  ...unavailable,
  code: 'error_test_rate_limited',
  kind: 'rate_limited',
  retryAt: new Date(Date.parse('2026-12-04T04:10:00.000Z')),
};

const unseen: ProviderError = {
  ...unavailable,
  code: 'error_test_not_found',
  kind: 'not_found',
  retry: 'permanent',
  progress: 'refused',
};

/**
 * Builds the checks over a forge that answers from tables and counts its calls, on a clock the test moves.
 * @param answer What `hasCommit` says for each repository: whether it holds the commit, or a failure; a repository not listed fails as unavailable.
 * @param reach Whether each repository's branch reaches the commit; a repository not listed fails as unavailable.
 * @returns The checks, the calls as repository and commit, and the clock.
 */
function checksOf(
  answer: Readonly<Record<string, boolean | ProviderError>>,
  reach: Readonly<Record<string, boolean>> = {},
) {
  const calls: string[] = [];
  const clock = { now: Date.parse('2026-12-04T04:00:00.000Z') };
  const never = async () => err(unavailable);
  const forge: Forge = {
    head: async (repository, branch) => ok(`${repository}@${branch}`),
    branch: never,
    commit: never,
    pull: never,
    findPull: never,
    openDraft: never,
    checks: never,
    rerun: never,
    ready: never,
    hasCommit: async (repository, commit) => {
      calls.push(`${repository}@${commit}`);
      const held = answer[repository] ?? unavailable;
      if (typeof held !== 'boolean') return err(held);
      return ok(held ? `${commit}${'0'.repeat(40 - commit.length)}` : undefined);
    },
    contains: async (repository, ancestor, head) => {
      calls.push(`reach ${head} ${ancestor}`);
      const reached = reach[repository];
      return reached === undefined ? err(unavailable) : ok(reached);
    },
  };
  const checks = commitChecksOf(new Map([['github', forge]]), () => clock.now);
  return { checks, calls, clock };
}

/**
 * Reads a verdict the way a test compares it: the project for one, else the verdict's kind.
 * @param verdict The verdict.
 * @returns The project or the kind.
 */
function shown(verdict: CommitVerdict): string {
  return verdict.kind === 'one' ? verdict.project : verdict.kind;
}

/**
 * Asks about the commits of a page's items.
 * @param items The page's items.
 * @param checks The checks.
 * @param routed The routing.
 * @param owned The items a project already ran.
 * @returns Each asked item's id with its project, or the verdict's kind.
 */
async function holders(
  items: readonly FeedItem[],
  checks: CommitChecks,
  routed: Routing = routing,
  owned: ReadonlySet<string> = new Set(),
) {
  const page = { items, next: feedPosition.parse('p-1'), complete: true };
  const verdicts = await holdersOf(feed, page, routed, checks, { owned, signal });
  return [...verdicts].map(([id, verdict]) => [id, shown(verdict)]);
}

describe('holdersOf', () => {
  test('finds the one project whose repository holds the commit a log line names, asking each project once', async () => {
    const { checks, calls } = checksOf({
      'acme/api': false,
      'acme/deploy': true,
      'acme/workers': false,
    });
    expect(await holders([incident('i-1')], checks)).toEqual([['i-1', 'deploy']]);
    expect(calls).toEqual(['acme/api@3f2a9c1', 'acme/deploy@3f2a9c1', 'acme/workers@3f2a9c1']);
  });

  test("keeps each forge's answer, so a second item on the same build asks nothing", async () => {
    const { checks, calls } = checksOf({
      'acme/api': false,
      'acme/deploy': true,
      'acme/workers': false,
    });
    const found = await holders([incident('i-1'), incident('i-2')], checks);
    expect(found.map(([, project]) => project)).toEqual(['deploy', 'deploy']);
    expect(calls).toHaveLength(3);
  });

  test.each([
    [
      'none',
      'no project holds it',
      { 'acme/api': false, 'acme/deploy': false, 'acme/workers': false },
    ],
    ['unknown', 'a forge cannot tell', { 'acme/api': false, 'acme/deploy': true }],
    [
      'deploy',
      'a forge cannot see one repository',
      { 'acme/api': unseen, 'acme/deploy': true, 'acme/workers': false },
    ],
  ])('finds %s when %s', async (verdict, _name, answer) => {
    const { checks } = checksOf(answer);
    expect(await holders([incident('i-1')], checks)).toEqual([['i-1', verdict]]);
  });

  test('finds a project by any of its repositories, and asks about an item whose text names another project, since the commit is proof', async () => {
    const { checks } = checksOf({
      'acme/api': false,
      'acme/deploy': false,
      'acme/deploy-jobs': true,
      'acme/workers': false,
    });
    const jobs = { forge: 'github', name: 'acme/deploy-jobs' as const, branch: 'main' };
    const routed = {
      ...routing,
      projects: routing.projects.map((project) =>
        project.name === 'deploy'
          ? { ...project, repositories: [...(project.repositories ?? []), jobs] }
          : project,
      ),
    };
    const named = incident('i-1', { title: untrusted('workers: cache flush failed') });
    expect(await holders([named], checks, routed)).toEqual([['i-1', 'deploy']]);
  });

  test('leaves out a project that names no repository a forge can be asked about, never waiting on it', async () => {
    const { checks } = checksOf({ 'acme/deploy': true, 'acme/workers': false });
    const unasked = { name: 'api', names: ['api'] };
    const routed = { ...routing, projects: [unasked, ...routing.projects.slice(1)] };
    expect(await holders([incident('i-1')], checks, routed)).toEqual([['i-1', 'deploy']]);
  });

  test.each([
    ['names no commit', {}, null],
    ['names a commit shorter than 7 hex digits', {}, '3f2a9c'],
    ['carries a label a project answers to', { labels: ['incident', 'svc:workers'] }, '3f2a9c1'],
    ['is closed', { state: 'closed' as const }, '3f2a9c1'],
  ])('asks no forge about an item that %s', async (_name, overrides, commit) => {
    const { checks, calls } = checksOf({ 'acme/deploy': true });
    expect(await holders([incident('i-1', overrides, commit)], checks)).toEqual([]);
    expect(calls).toEqual([]);
  });

  test('asks no forge about an item a project already ran, since that project keeps it', async () => {
    const { checks, calls } = checksOf({ 'acme/deploy': true });
    expect(await holders([incident('i-1')], checks, routing, new Set(['i-1']))).toEqual([]);
    expect(calls).toEqual([]);
  });

  test('stops asking a forge that is rate limited until the time it names, for every item and repository', async () => {
    const { checks, calls, clock } = checksOf({ 'acme/api': limited, 'acme/deploy': true });
    const found = await holders([incident('i-1'), incident('i-2')], checks);
    expect(found).toEqual([
      ['i-1', 'unknown'],
      ['i-2', 'unknown'],
    ]);
    expect(calls).toEqual(['acme/api@3f2a9c1']);
    clock.now = Date.parse('2026-12-04T04:09:59.000Z');
    await holders([incident('i-3')], checks);
    expect(calls).toHaveLength(1);
    clock.now = Date.parse('2026-12-04T04:10:00.000Z');
    await holders([incident('i-3')], checks);
    expect(calls).toHaveLength(2);
  });

  test('stops asking a forge that failed with no time named for a minute', async () => {
    const { checks, calls, clock } = checksOf({});
    await holders([incident('i-1'), incident('i-2')], checks);
    expect(calls).toHaveLength(1);
    clock.now += 59_000;
    await holders([incident('i-3')], checks);
    expect(calls).toHaveLength(1);
    clock.now += 1_000;
    await holders([incident('i-3')], checks);
    expect(calls).toHaveLength(2);
  });

  test('asks again after a while about a repository the forge cannot see, and one that did not hold the commit, which may be pushed later', async () => {
    const answer = { 'acme/api': unseen, 'acme/deploy': true, 'acme/workers': false };
    const { checks, calls, clock } = checksOf(answer);
    expect(await holders([incident('i-1'), incident('i-2')], checks)).toEqual([
      ['i-1', 'deploy'],
      ['i-2', 'deploy'],
    ]);
    expect(calls).toHaveLength(3);
    clock.now += 15 * 60_000;
    expect(await holders([incident('i-3')], checks)).toEqual([['i-3', 'deploy']]);
    expect(calls).toEqual([
      'acme/api@3f2a9c1',
      'acme/deploy@3f2a9c1',
      'acme/workers@3f2a9c1',
      'acme/api@3f2a9c1',
      'acme/workers@3f2a9c1',
    ]);
  });

  test.each([
    ['deploy', 'only one branch reaches it', { 'acme/deploy': true, 'acme/workers': false }],
    ['several', 'both branches reach it', { 'acme/deploy': true, 'acme/workers': true }],
    ['several', 'no branch reaches it', { 'acme/deploy': false, 'acme/workers': false }],
    ['unknown', 'a forge cannot compare', { 'acme/deploy': true }],
  ])(
    'finds %s when two repositories hold the commit, as a fork does, and %s',
    async (verdict, _name, reach) => {
      const answer = { 'acme/api': false, 'acme/deploy': true, 'acme/workers': true };
      const { checks, calls } = checksOf(answer, reach);
      expect(await holders([incident('i-1')], checks)).toEqual([['i-1', verdict]]);
      expect(calls).toContain(`reach acme/deploy@main 3f2a9c1${'0'.repeat(33)}`);
    },
  );
});

describe('heldBack', () => {
  const page = (items: readonly FeedItem[]) => ({
    items,
    next: feedPosition.parse('p-1'),
    complete: true,
  });

  test('holds a page while a forge cannot tell, at most an hour from when its item was first held', () => {
    const { checks, clock } = checksOf({});
    const unknown = new Map<string, CommitVerdict>([['i-1', { kind: 'unknown' }]]);
    const items = [incident('i-1'), incident('i-2')];
    expect(heldBack('logs', page(items), unknown, checks)).toBe(true);
    clock.now += 59 * 60_000;
    expect(heldBack('logs', page(items), unknown, checks)).toBe(true);
    clock.now += 60_000;
    expect(heldBack('logs', page(items), unknown, checks)).toBe(false);
    expect(checks.held.size).toBe(0);
  });

  test('holds a mount at most an hour from its first held poll, though its items get new versions and new items arrive', () => {
    const { checks, clock } = checksOf({});
    const unknown = new Map<string, CommitVerdict>([
      ['i-1', { kind: 'unknown' }],
      ['i-2', { kind: 'unknown' }],
    ]);
    const seen = (minutes: number, ids: readonly string[]) => {
      clock.now = Date.parse('2026-12-04T04:00:00.000Z') + minutes * 60_000;
      const version = new Date(clock.now).toISOString();
      return page(ids.map((id) => incident(id, { version })));
    };
    expect(heldBack('logs', seen(0, ['i-1']), unknown, checks)).toBe(true);
    expect(heldBack('logs', seen(30, ['i-1']), unknown, checks)).toBe(true);
    expect(heldBack('logs', seen(59, ['i-1', 'i-2']), unknown, checks)).toBe(true);
    expect(heldBack('logs', seen(60, ['i-1', 'i-2']), unknown, checks)).toBe(false);
    expect(heldBack('logs', seen(61, ['i-2']), unknown, checks)).toBe(true);
  });

  test('holds no page whose commits were all answered, and none when routing asks no forge', () => {
    const { checks } = checksOf({});
    const answered = new Map<string, CommitVerdict>([
      ['i-1', { kind: 'one', project: 'deploy' }],
      ['i-2', { kind: 'several' }],
    ]);
    const items = [incident('i-1'), incident('i-2')];
    expect(heldBack('logs', page(items), answered, checks)).toBe(false);
    const unknown = new Map<string, CommitVerdict>([['i-1', { kind: 'unknown' }]]);
    expect(heldBack('logs', page(items), unknown, undefined)).toBe(false);
  });
});

describe('commitGaps', () => {
  test('names each project whose commits no forge can be asked about, with why, so routing by commit is never off in silence', () => {
    const { checks } = checksOf({});
    const many = Array.from({ length: 11 }, (_unused, at) => ({
      forge: 'github',
      name: `acme/w${at}` as const,
      branch: 'main',
    }));
    const routed: Routing = {
      projects: [
        ...routing.projects.slice(0, 1),
        { name: 'deploy', names: ['deploy'] },
        { name: 'workers', names: ['workers'], repositories: many },
        {
          name: 'jobs',
          names: ['jobs'],
          repositories: [{ forge: 'gitlab', name: 'acme/jobs', branch: 'main' }],
        },
      ],
    };
    expect(commitGaps(routed, checks.forges)).toEqual({
      gaps: [
        { project: 'deploy', why: 'no repository a forge can be asked about' },
        { project: 'workers', why: 'more than 10 repositories' },
        { project: 'jobs', why: 'forge gitlab cannot look up commits' },
      ],
      askable: true,
    });
    expect(commitGaps(routing, checks.forges)).toEqual({ gaps: [], askable: true });
    expect(commitGaps(routing, new Map()).askable).toBe(false);
  });
});
