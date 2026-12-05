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
import { holdersOf, type CommitChecks } from '../../src/feeds/commits';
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

/**
 * Builds the checks over a forge whose `hasCommit` answers from a table and counts its calls.
 * @param answer What the forge says for each repository; a repository not listed fails.
 * @returns The checks and the calls, as repository and commit.
 */
function checksOf(answer: Readonly<Record<string, boolean>>) {
  const calls: string[] = [];
  const never = async () => err(unavailable);
  const forge: Forge = {
    head: never,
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
      const held = answer[repository];
      return held === undefined ? err(unavailable) : ok(held);
    },
  };
  const checks: CommitChecks = { forges: new Map([['github', forge]]), known: new Map() };
  return { checks, calls };
}

/**
 * Finds the holders of a page's items.
 * @param items The page's items.
 * @param checks The checks.
 * @param routed The routing.
 * @returns The project by item id.
 */
function holders(items: readonly FeedItem[], checks: CommitChecks, routed: Routing = routing) {
  const page = { items, next: feedPosition.parse('p-1'), complete: true };
  return holdersOf(feed, page, routed, checks, signal);
}

describe('holdersOf', () => {
  test('finds the one project whose repository holds the commit a log line names, asking each project once', async () => {
    const { checks, calls } = checksOf({
      'acme/api': false,
      'acme/deploy': true,
      'acme/workers': false,
    });
    expect([...(await holders([incident('i-1')], checks))]).toEqual([['i-1', 'deploy']]);
    expect(calls).toEqual(['acme/api@3f2a9c1', 'acme/deploy@3f2a9c1', 'acme/workers@3f2a9c1']);
  });

  test("keeps each forge's answer, so a second item on the same build asks nothing", async () => {
    const { checks, calls } = checksOf({
      'acme/api': false,
      'acme/deploy': true,
      'acme/workers': false,
    });
    const found = await holders([incident('i-1'), incident('i-2')], checks);
    expect([...found.values()]).toEqual(['deploy', 'deploy']);
    expect(calls).toHaveLength(3);
  });

  test.each([
    ['no project holds it', { 'acme/api': false, 'acme/deploy': false, 'acme/workers': false }],
    ['two projects hold it', { 'acme/api': false, 'acme/deploy': true, 'acme/workers': true }],
    ['a forge cannot tell', { 'acme/api': false, 'acme/deploy': true }],
  ])('finds no project when %s', async (_name, answer) => {
    const { checks } = checksOf(answer);
    expect((await holders([incident('i-1')], checks)).size).toBe(0);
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
    expect([...(await holders([named], checks, routed))]).toEqual([['i-1', 'deploy']]);
  });

  test('finds no project when one project names no repository a forge can be asked about', async () => {
    const { checks } = checksOf({ 'acme/deploy': true, 'acme/workers': false });
    const unasked = { name: 'api', names: ['api'] };
    const routed = { ...routing, projects: [unasked, ...routing.projects.slice(1)] };
    expect((await holders([incident('i-1')], checks, routed)).size).toBe(0);
  });

  test.each([
    ['names no commit', {}, null],
    ['names a commit shorter than 7 hex digits', {}, '3f2a9c'],
    ['carries a label a project answers to', { labels: ['incident', 'svc:workers'] }, '3f2a9c1'],
    ['is closed', { state: 'closed' as const }, '3f2a9c1'],
  ])('asks no forge about an item that %s', async (_name, overrides, commit) => {
    const { checks, calls } = checksOf({ 'acme/deploy': true });
    expect((await holders([incident('i-1', overrides, commit)], checks)).size).toBe(0);
    expect(calls).toEqual([]);
  });
});
