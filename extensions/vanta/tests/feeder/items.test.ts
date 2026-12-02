import { describe, expect, test } from 'bun:test';
import {
  err,
  feedPosition,
  ok,
  upstreamId,
  type FeedItem,
  type Logger,
  type ProviderError,
} from '@edgar/core';
import { z } from 'zod';
import { refusedWrite } from '../../src/client/mapping';
import type { Answer } from '../../src/client/rest';
import type { Session } from '../../src/client/token';
import { placePages } from '../../src/feeder/places';
import { vantaFeeder, type VantaFeedContext } from '../../src/feeder/poll';

const signal = new AbortController().signal;
const now = Date.parse('2026-11-28T10:00:00Z');
const since = '2026-11-28T08:00:00.000Z';
const testId = 'container-packages-checked';
const placement = {
  places: {
    'registry.example.com/images/payments': 'API',
    'registry.example.com/images/web': 'web',
  },
  defaultProject: 'infra',
};

/** What a fake Vanta answers: the tests, the resources failing each, the vulnerabilities and the assets, as Vanta's answers hold them, and a failure for a path. */
interface Account {
  readonly tests: readonly Record<string, unknown>[];
  readonly entities?: readonly Record<string, unknown>[];
  readonly moreEntities?: boolean;
  readonly vulnerabilities?: readonly unknown[];
  readonly assets?: readonly unknown[];
  readonly failures?: Readonly<Record<string, ProviderError>>;
  readonly endless?: boolean;
  readonly moreTests?: boolean;
}

/**
 * Builds one test as Vanta lists it.
 * @param extra Fields to override.
 * @returns The test.
 */
function vantaTest(extra: Record<string, unknown> = {}) {
  return {
    id: testId,
    name: 'Packages are checked',
    lastTestRunDate: '2026-11-28T09:17:38.463Z',
    latestFlipDate: '2026-11-28T09:00:00.000Z',
    description: 'Verifies packages.',
    failureDescription: 'Open vulnerabilities.',
    remediationDescription: 'Fix them.',
    category: 'Vulnerabilities',
    status: 'NEEDS_ATTENTION',
    remediationStatusInfo: null,
    ...extra,
  };
}

/**
 * Builds one failing resource, named as Vanta names a vulnerability: its package and advisory.
 * @param id Its id, which is the vulnerability's.
 * @param displayName Its name.
 * @returns The resource.
 */
function entity(id: string, displayName = 'openssl:3.5.9-r1/CVE-2026-1') {
  return {
    id,
    entityStatus: 'FAILING',
    displayName,
    responseType: 'Container Vulnerability',
    createdDate: '2026-11-27T08:00:00.000Z',
  };
}

/** Two images that hold the same vulnerable package, and a vulnerability whose asset is not listed. */
const images = {
  entities: [entity('v-1'), entity('v-2'), entity('v-3', 'zlib:1.3/CVE-2026-2')],
  vulnerabilities: [
    { id: 'v-1', targetId: 'a-1', fixedVersion: '3.5.10-r0' },
    { id: 'v-2', targetId: 'a-2', fixedVersion: null },
    { id: 'v-3', targetId: 'a-2' },
    { id: 'v-4', targetId: 'gone' },
    { unreadable: true },
  ],
  assets: [
    { id: 'a-1', name: 'registry.example.com/images/payments:1.2' },
    { id: 'a-2', name: 'registry.example.com/images/web@sha256:abc1' },
  ],
};

/**
 * A fake session over an account.
 * @param account The account.
 * @returns The session and the paths it read and wrote.
 */
function sessionOf(account: Account) {
  const reads: string[] = [];
  const sizes: (string | null)[] = [];
  const cursors: (string | null)[] = [];
  const posts: string[] = [];
  const answer = (json: unknown): Answer => ({ json, headers: new Headers(), bytes: 0 });
  const page = (data: readonly unknown[], more = false) => ({
    results: {
      data,
      pageInfo: { hasNextPage: more, endCursor: more ? `c-${reads.length}` : null },
    },
  });
  const bodyOf = (path: string): unknown => {
    if (path === '/v1/tests') return page(account.tests, account.moreTests);
    if (path.endsWith('/entities')) return page(account.entities ?? [], account.moreEntities);
    if (path === '/v1/vulnerabilities') return page(account.vulnerabilities ?? [], account.endless);
    if (path === '/v1/vulnerable-assets') return page(account.assets ?? []);
    return account.tests.find((each) => path === `/v1/tests/${String(each['id'])}`);
  };
  const session: Session = {
    get: async (_call, path, query) => {
      reads.push(path);
      if (path.endsWith('/entities')) sizes.push(query.get('pageSize'));
      if (path === '/v1/vulnerabilities') cursors.push(query.get('pageCursor'));
      const failure = account.failures?.[path];
      return failure === undefined ? ok(answer(bodyOf(path))) : err(failure);
    },
    post: async (_call, path) => {
      posts.push(path);
      return ok(answer(undefined));
    },
  };
  return { session, reads, sizes, cursors, posts };
}

const Split = z.object({ split: z.array(z.string()).default([]) });

/**
 * Polls an account once in a later sweep.
 * @param account The account.
 * @param split The items of split tests the position remembers.
 * @param mount The mount's other settings.
 * @returns The items, what the position then remembers, and what was read.
 */
async function poll(
  account: Account,
  split?: readonly string[],
  mount: Pick<VantaFeedContext, 'log' | 'internalRepositories' | 'internalPulls'> = {},
) {
  const { session, reads, sizes, cursors } = sessionOf(account);
  const position = {
    since,
    started: null,
    cursor: null,
    ...(split === undefined ? {} : { split }),
  };
  const result = await vantaFeeder({ session, now: () => now, placement, ...mount }).poll(
    feedPosition.parse(JSON.stringify(position)),
    signal,
  );
  if (!result.ok) return { failure: result.error, items: [], split: [], reads, sizes, cursors };
  const kept = Split.parse(JSON.parse(result.value.next)).split;
  return { failure: undefined, items: result.value.items, split: kept, reads, sizes, cursors };
}

/**
 * Names items by id and state.
 * @param items The items.
 * @returns The names.
 */
function named(items: readonly FeedItem[]) {
  return items.map((item) => `${item.upstreamId} ${item.state}`);
}

/**
 * Builds a provider failure of the Vanta client.
 * @param retry Whether trying again may help.
 * @returns The failure.
 */
function failure(retry: 'temporary' | 'permanent'): ProviderError {
  return {
    ...refusedWrite({ operation: 'assets.list', target: undefined }, 'refused'),
    retry,
  };
}

describe('a test that fails on vulnerabilities', () => {
  test('is one item per project, each with its own resources, where they are and the version that fixes them', async () => {
    const { items, split } = await poll({ tests: [vantaTest()], ...images });
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`]);
    expect(items.map((item) => item.labels)).toEqual([
      ['compliance', 'svc:api', 'default:infra'],
      ['compliance', 'svc:web', 'default:infra'],
    ]);
    expect(String(items[0]?.title)).toBe('Vanta test failing: Packages are checked (api)');
    expect(items[0]?.body).toContain(
      '- openssl:3.5.9-r1/CVE-2026-1 (Container Vulnerability) in registry.example.com/images/payments:1.2, fixed in 3.5.10-r0',
    );
    expect(items[0]?.body).not.toContain('images/web');
    expect(items[1]?.body).toContain('images/web');
    expect(items[1]?.body).toContain('zlib');
    expect(split).toEqual([`${testId}:api`, `${testId}:web`]);
  });

  test('says that more resources fail it, in each project, and names no findings then', async () => {
    const { items } = await poll({ tests: [vantaTest()], ...images, moreEntities: true });
    expect(items.map((item) => item.body.includes('and more'))).toEqual([true, true]);
    expect(items.map((item) => item.findings)).toEqual([undefined, undefined]);
  });

  test('is one item when its id holds the mark that splits an id', async () => {
    const tests = [vantaTest({ id: 'custom:check' })];
    const { items } = await poll({ tests, ...images });
    expect(named(items)).toEqual(['custom:check open']);
  });

  test('takes an asset with a blank name as no place', async () => {
    const assets = [{ id: 'a-1', name: ' ' }, images.assets[1]];
    const { items } = await poll({ tests: [vantaTest()], ...images, assets });
    expect(named(items)).toEqual([`${testId}:web open`]);
    expect(items[0]?.findings).toBeUndefined();
  });

  test('keys a finding by its asset, so a decision about one image says nothing of another', async () => {
    const { items } = await poll({ tests: [vantaTest()], ...images });
    expect(items.map((item) => item.findings)).toEqual([
      [`${testId}|registry.example.com/images/payments|openssl:3.5.9-r1/cve-2026-1`],
      [
        `${testId}|registry.example.com/images/web|openssl:3.5.9-r1/cve-2026-1`,
        `${testId}|registry.example.com/images/web|zlib:1.3/cve-2026-2`,
      ],
    ]);
  });

  test("lists a resource with no place in every project's item, and names no findings there", async () => {
    const entities = [...images.entities, entity('v-4', 'curl:8/CVE-2026-3')];
    const { items } = await poll({ tests: [vantaTest()], ...images, entities });
    expect(items.map((item) => item.body.includes('curl:8'))).toEqual([true, true]);
    expect(items.map((item) => item.findings)).toEqual([undefined, undefined]);
  });

  test.each([
    ['no resource has a place', { vulnerabilities: [] }],
    [
      'Vanta does not list its assets to the application',
      { failures: { '/v1/vulnerable-assets': failure('permanent') } },
    ],
  ])('is one item, as before, when %s', async (_case, extra) => {
    const warned: string[] = [];
    const log: Logger = {
      info: () => undefined,
      warn: (message) => {
        warned.push(message);
      },
      error: () => undefined,
    };
    const { items } = await poll({ tests: [vantaTest()], ...images, ...extra }, [], { log });
    expect(named(items)).toEqual([`${testId} open`]);
    expect(warned).toHaveLength('failures' in extra ? 1 : 0);
  });

  test('leaves out a vulnerability in an asset of an internal repository, and is not raised when every one is', async () => {
    const assets = [{ id: 'a-1', name: 'Acme/Tools' }, images.assets[1]];
    const mount = { internalRepositories: ['acme/tools'] };
    const some = await poll({ tests: [vantaTest()], ...images, assets }, [], mount);
    expect(named(some.items)).toEqual([`${testId}:web open`]);
    expect(some.items[0]?.body).not.toContain('Acme/Tools');
    const entities = [entity('v-1')];
    const all = await poll({ tests: [vantaTest()], ...images, assets, entities }, [], mount);
    expect(all.items).toEqual([]);
  });

  test('reads fewer resources of a test whose pull requests GitHub is asked about', async () => {
    const internalPulls = { tests: [testId], reason: 'Internal tooling.' };
    const listed = await poll({ tests: [vantaTest()], ...images }, [], { internalPulls });
    const other = await poll({ tests: [vantaTest()], ...images });
    expect([listed.sizes, other.sizes]).toEqual([['20'], ['100']]);
  });

  test('is read again on the next poll when Vanta cannot say where they are for now', async () => {
    const failures = { '/v1/vulnerabilities': failure('temporary') };
    const { failure: found } = await poll({ tests: [vantaTest()], ...images, failures });
    expect(found?.retry).toBe('temporary');
  });

  test('reads the places once a poll, up to a bound, and not at all without a newly failing test', async () => {
    const tests = [vantaTest(), vantaTest({ id: 'packages-checked' })];
    const { reads } = await poll({ tests, ...images, endless: true });
    expect(reads.filter((path) => path === '/v1/vulnerabilities')).toHaveLength(placePages);
    expect(reads.filter((path) => path === '/v1/vulnerable-assets')).toHaveLength(1);
    const passing = await poll({ tests: [vantaTest({ status: 'OK' })], ...images });
    expect(passing.reads).toEqual(['/v1/tests']);
    const empty = await poll({ tests: [vantaTest()] });
    expect(empty.reads.filter((path) => path.startsWith('/v1/vulner'))).toEqual([]);
    const other = await poll({ tests: [vantaTest()], entities: [entity('v-1')] });
    expect(other.reads).not.toContain('/v1/vulnerable-assets');
  });

  test('reads each page of the vulnerabilities from where the last one ended', async () => {
    const { cursors } = await poll({ tests: [vantaTest()], ...images, endless: true });
    expect(new Set(cursors).size).toBe(placePages);
    expect(cursors[0]).toBeNull();
  });
});

describe('the items of a split test', () => {
  const both = [`${testId}:api`, `${testId}:web`, 'other-test:web'];

  test('close when the test passes, and leave another test alone', async () => {
    const { items, split } = await poll({ tests: [vantaTest({ status: 'OK' })] }, both);
    expect(named(items)).toEqual([
      `${testId} closed`,
      `${testId}:api closed`,
      `${testId}:web closed`,
    ]);
    expect(split).toEqual(['other-test:web']);
  });

  test('close for a project the test no longer fails in, unless more resources were to read', async () => {
    const entities = [entity('v-1')];
    const account = { tests: [vantaTest()], ...images, entities };
    const whole = await poll(account, both);
    expect(named(whole.items)).toEqual([`${testId}:api open`, `${testId}:web closed`]);
    expect(whole.split).toEqual(['other-test:web', `${testId}:api`]);
    const part = await poll({ ...account, moreEntities: true }, both);
    expect(named(part.items)).toEqual([`${testId}:api open`]);
    expect(part.split).toEqual([`${testId}:web`, 'other-test:web', `${testId}:api`]);
  });
});

describe('the position', () => {
  test('keeps the open items of split tests while a sweep still has pages', async () => {
    const { split } = await poll({ tests: [], moreTests: true }, ['other-test:web']);
    expect(split).toEqual(['other-test:web']);
  });

  test('keeps the newest 80 of them, and none whose id is too long', async () => {
    const old = Array.from({ length: 80 }, (_unused, index) => `other-test:${index}`);
    const account = { tests: [vantaTest({ id: 'a'.repeat(149) }), vantaTest()], ...images };
    const { items, split } = await poll(account, old);
    expect(items).toHaveLength(4);
    expect(split).toEqual([...old.slice(2), `${testId}:api`, `${testId}:web`]);
  });
});

describe('reading one test', () => {
  /**
   * Reads one card as a person names it.
   * @param named What they named.
   * @param account The account.
   * @returns The item's id, or undefined.
   */
  async function read(named: string, account: Account = { tests: [vantaTest()], ...images }) {
    const { session } = sessionOf(account);
    const item = await vantaFeeder({ session, now: () => now, placement }).item?.(named, signal);
    if (item?.ok !== true) throw new Error('the read failed');
    return item.value?.upstreamId;
  }

  test.each([
    [`${testId}:API`, `${testId}:api`],
    [`https://app.vanta.com/tests/${testId}:web`, `${testId}:web`],
    [`${testId}:other`, undefined],
    [testId, undefined],
    ['no such card', undefined],
    ['../../etc', undefined],
  ])('finds %s as the project of it that fails', async (named, found) => {
    expect(await read(named)).toBe(found === undefined ? undefined : upstreamId.parse(found));
  });

  test('finds a test that fails in one place by its id, and none that passes', async () => {
    const one = { tests: [vantaTest()], ...images, entities: [entity('v-1')] };
    expect(String(await read(testId, one))).toBe(`${testId}:api`);
    expect(await read(testId, { tests: [vantaTest({ status: 'OK' })] })).toBeUndefined();
    const gone = refusedWrite({ operation: 'tests.get', target: testId }, 'refused');
    const failures: Account['failures'] = {
      [`/v1/tests/${testId}`]: { ...gone, code: 'error_vanta_not_found' },
    };
    expect(await read(testId, { tests: [], failures })).toBeUndefined();
  });
});

describe("closing a project's part of a test", () => {
  /**
   * Closes an item and lists the resources deactivated.
   * @param id The item.
   * @param account The account.
   * @returns The ids of the resources, or the failure's code.
   */
  async function closed(id: string, account: Account = { tests: [], ...images }) {
    const { session, posts } = sessionOf(account);
    const feeder = vantaFeeder({ session, now: () => now, placement, upstream: true });
    const silence = {
      upstreamId: upstreamId.parse(id),
      note: 'Not deployed.',
      reason: 'unused',
      decidedAt: '2026-11-28T00:00:00.000Z',
    } as const;
    const sent = await feeder.silence?.(silence, signal);
    expect(posts.every((path) => path.startsWith(`/v1/tests/${testId}/entities/`))).toBe(true);
    const ids = posts.map((path) => path.split('/').at(-2));
    return sent?.ok === true ? ids : sent?.error.code;
  }

  test('deactivates only the resources in an asset of that project', async () => {
    const entities = [...images.entities, entity('v-4')];
    const account = { tests: [], ...images, entities };
    expect(await closed(`${testId}:web`, account)).toEqual(['v-2', 'v-3']);
    expect(await closed(`${testId}:api`, account)).toEqual(['v-1']);
    expect(await closed(testId, account)).toEqual(['v-1', 'v-2', 'v-3', 'v-4']);
  });

  test('deactivates nothing when Vanta cannot say where the resources are', async () => {
    const failures = { '/v1/vulnerable-assets': failure('permanent') };
    const code = await closed(`${testId}:web`, { tests: [], ...images, failures });
    expect(code).toBe(failure('permanent').code);
  });
});
