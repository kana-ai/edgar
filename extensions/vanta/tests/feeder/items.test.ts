import { describe, expect, test } from 'bun:test';
import {
  err,
  feedPosition,
  ok,
  upstreamId,
  type FeedItem,
  type Logger,
  type ProviderError,
  type Priority,
} from '@edgar/core';
import { z } from 'zod';
import { refusedWrite } from '../../src/client/mapping';
import type { Answer } from '../../src/client/rest';
import type { Session } from '../../src/client/token';
import { entityLimit, siteLimit } from '../../src/feeder/items';
import { lookupLimit, placePages } from '../../src/feeder/places';
import { vantaFeeder, type VantaFeedContext } from '../../src/feeder/poll';
import type { SiteChecker } from '../../src/site/check';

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
  readonly byIdOnly?: {
    readonly vulnerabilities: readonly unknown[];
    readonly assets: readonly unknown[];
  };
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
    const [, kind, id] = /^\/v1\/(vulnerabilities|vulnerable-assets)\/(.+)$/.exec(path) ?? [];
    if (kind !== undefined) {
      const { vulnerabilities = [], assets = [] } = account.byIdOnly ?? {};
      const listed = kind === 'vulnerabilities' ? vulnerabilities : assets;
      return listed.find((each) => z.object({ id: z.string() }).safeParse(each).data?.id === id);
    }
    return account.tests.find((each) => path === `/v1/tests/${String(each['id'])}`);
  };
  const session: Session = {
    get: async (_call, path, query) => {
      reads.push(path);
      if (path.endsWith('/entities')) sizes.push(query.get('pageSize'));
      if (path === '/v1/vulnerabilities') cursors.push(query.get('pageCursor'));
      const failure = account.failures?.[path];
      if (failure !== undefined) return err(failure);
      const body = bodyOf(path);
      return body === undefined && path.startsWith('/v1/vulner') ? err(notFound) : ok(answer(body));
    },
    post: async (_call, path) => {
      posts.push(path);
      return ok(answer(undefined));
    },
  };
  return { session, reads, sizes, cursors, posts };
}

const Remembered = z.object({ raised: z.array(z.tuple([z.string(), z.string()])).default([]) });

/** An item the position remembers: its id, and the mark of the resources it was raised with. */
type Raised = [string, string];

/**
 * Remembers items by id, with a mark no resources have.
 * @param ids The ids.
 * @returns What the position holds.
 */
function known(ids: readonly string[]): Raised[] {
  return ids.map((id) => [id, '00000000']);
}

/**
 * Polls an account once in a later sweep.
 * @param account The account.
 * @param raised The items the position remembers.
 * @param mount The mount's other settings.
 * @returns The items, what the position then remembers, and what was read.
 */
async function poll(
  account: Account,
  raised?: readonly Raised[],
  mount: Pick<
    VantaFeedContext,
    'log' | 'internalRepositories' | 'internalPulls' | 'placement' | 'site'
  > = {},
) {
  const { session, reads, sizes, cursors } = sessionOf(account);
  const position = {
    since,
    started: null,
    cursor: null,
    ...(raised === undefined ? {} : { raised }),
  };
  const result = await vantaFeeder({ session, now: () => now, placement, ...mount }).poll(
    feedPosition.parse(JSON.stringify(position)),
    signal,
  );
  if (!result.ok)
    return { failure: result.error, items: [], raised: [], ids: [], reads, sizes, cursors };
  const kept = Remembered.parse(JSON.parse(result.value.next)).raised;
  const ids = kept.map(([id]) => id);
  const { items } = result.value;
  return { failure: undefined, items, raised: kept, ids, reads, sizes, cursors };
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

/** What Vanta answers for a vulnerability or an asset it does not know. */
const notFound: ProviderError = { ...failure('permanent'), code: 'error_vanta_not_found' };

describe('a test that fails on vulnerabilities', () => {
  test('is one item per project, each with its own resources, where they are and the version that fixes them', async () => {
    const { items, ids } = await poll({ tests: [vantaTest()], ...images });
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
    expect(ids).toEqual([`${testId}:api`, `${testId}:web`]);
  });

  test.each<readonly [string, Priority | undefined]>([
    ['OVERDUE', 'urgent'],
    ['DUE_SOON', 'high'],
    ['NEEDS_WORK', undefined],
  ])('gives a test whose remediation is %s the card priority %s', async (status, priority) => {
    const remediationStatusInfo = { status, soonestRemediateByDate: null, itemCount: 3 };
    const { items } = await poll({ tests: [vantaTest({ remediationStatusInfo })], ...images });
    expect(items.map((item) => item.priority)).toEqual([priority, priority]);
  });

  test('says a fix exists when Vanta names a fixed version for a resource, and nothing when it names none', async () => {
    const { items } = await poll({ tests: [vantaTest()], ...images });
    expect(items.map((item) => item.fixable)).toEqual([true, undefined]);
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
    expect(named(items)).toEqual([`${testId}:web open`, `${testId} open`]);
    expect(items[0]?.body).not.toContain('payments');
    expect(items[1]?.findings).toEqual([`${testId}|openssl:3.5.9-r1/cve-2026-1`]);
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

  test("lists a resource with no place once, in an item of its own that routes by its name, never in a project's item", async () => {
    const entities = [...images.entities, entity('v-4', 'curl:8/CVE-2026-3')];
    const { items } = await poll({ tests: [vantaTest()], ...images, entities });
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`, `${testId} open`]);
    expect(items.map((item) => item.body.includes('curl:8'))).toEqual([false, false, true]);
    expect(items[2]?.body).not.toContain('openssl');
    expect(items[2]?.labels).toEqual(['compliance', 'svc:cve-2026-3', 'default:infra']);
    expect(items[2]?.findings).toEqual([`${testId}|curl:8/cve-2026-3`]);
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

  test('places a resource the lists left out by reading it, and its asset, by id', async () => {
    const entities = [...images.entities, entity('v-9', 'curl:8/CVE-2026-3')];
    const byIdOnly = {
      vulnerabilities: [{ id: 'v-9', targetId: 'a-9', fixedVersion: '8.1' }],
      assets: [{ id: 'a-9', name: 'registry.example.com/images/web:2' }],
    };
    const { items, reads } = await poll({ tests: [vantaTest()], ...images, entities, byIdOnly });
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`]);
    expect(items[1]?.body).toContain(
      'curl:8/CVE-2026-3 (Container Vulnerability) in registry.example.com/images/web:2, fixed in 8.1',
    );
    expect(reads).toContain('/v1/vulnerabilities/v-9');
    expect(reads).toContain('/v1/vulnerable-assets/a-9');
  });

  test('reads at most the lookup bound by id in one poll, and keeps a resource Vanta does not know unplaced', async () => {
    const extra = Array.from({ length: lookupLimit + 10 }, (_, index) =>
      entity(`u-${index}`, `pkg${index}:1/CVE-2026-${index}`),
    );
    const entities = [...images.entities, ...extra];
    const { items, reads } = await poll({ tests: [vantaTest()], ...images, entities });
    const byId = reads.filter((path) => /^\/v1\/vulner[a-z-]+\/./.test(path));
    expect(byId).toHaveLength(lookupLimit);
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`, `${testId} open`]);
  });

  test('is read again on the next poll when a read by id fails for now', async () => {
    const entities = [...images.entities, entity('v-9', 'curl:8/CVE-2026-3')];
    const failures = { '/v1/vulnerabilities/v-9': failure('temporary') };
    const { failure: found } = await poll({ tests: [vantaTest()], ...images, entities, failures });
    expect(found?.retry).toBe('temporary');
  });

  test('reads each page of the vulnerabilities from where the last one ended', async () => {
    const { cursors } = await poll({ tests: [vantaTest()], ...images, endless: true });
    expect(new Set(cursors).size).toBe(placePages);
    expect(cursors[0]).toBeNull();
  });
});

describe('a test that fails on a website', () => {
  /**
   * Builds a website Vanta names as a failing resource.
   * @param displayName Its name.
   * @returns The resource.
   */
  function website(displayName: string) {
    return { ...entity(`u-${displayName}`, displayName), responseType: 'URL' };
  }

  /**
   * A fake checker that answers what a live check of a passing site finds, and the names it was asked about.
   * @returns The checker and the names.
   */
  function checker() {
    const names: string[] = [];
    const site: SiteChecker = async (name) => {
      names.push(name);
      return {
        host: name,
        text: 'https on port 443: TLSv1.3; the certificate chain verifies; the certificate is valid until 2027-02-05.',
      };
    };
    return { site, names };
  }

  const expiry = vantaTest({ id: 'ssl-used-expiry', name: 'Certificate has not expired' });

  test('carries what a live check of the website found, fenced as data, after its resources', async () => {
    const { site, names } = checker();
    const { items } = await poll({ tests: [expiry], entities: [website('www.example.com')] }, [], {
      site,
    });
    const body = String(items[0]?.body);
    expect(names).toEqual(['www.example.com']);
    expect(body).toContain('- www.example.com (URL)');
    expect(body).toContain('Live check of www.example.com:\n<<<data-');
    expect(body).toContain('Data from live check.');
    expect(body).toContain('the certificate is valid until 2027-02-05');
    expect(body.indexOf('Live check of')).toBeGreaterThan(body.indexOf('Failing resources:'));
  });

  test('checks a website once a poll for every test that fails on it, and no more websites than the bound', async () => {
    const { site, names } = checker();
    const ciphers = vantaTest({ id: 'ssl-good-ciphers', name: 'Strong ciphers' });
    const hosts = Array.from({ length: siteLimit + 1 }, (_unused, at) => `site${at}.example.com`);
    const { items } = await poll({ tests: [expiry, ciphers], entities: hosts.map(website) }, [], {
      site,
    });
    expect(names).toEqual(hosts.slice(0, siteLimit));
    expect(items.map((item) => String(item.body).includes(`Live check of ${hosts[0]}:`))).toEqual([
      true,
      true,
    ]);
    expect(String(items[0]?.body)).not.toContain(`Live check of ${hosts[siteLimit]}`);
  });

  test('checks nothing for a resource that is not a website', async () => {
    const { site, names } = checker();
    const { items } = await poll({ tests: [vantaTest()], ...images }, [], { site });
    expect(items).toHaveLength(2);
    expect(names).toEqual([]);
    expect(String(items[0]?.body)).not.toContain('Live check');
  });
});

describe('the items of a split test', () => {
  const both = known([`${testId}:api`, `${testId}:web`, 'other-test:web']);

  test('close when the test passes, and leave another test alone', async () => {
    const { items, ids } = await poll({ tests: [vantaTest({ status: 'OK' })] }, both);
    expect(named(items)).toEqual([
      `${testId} closed`,
      `${testId}:api closed`,
      `${testId}:web closed`,
    ]);
    expect(ids).toEqual(['other-test:web']);
  });

  test('close for a project the test no longer fails in, unless more resources were to read', async () => {
    const entities = [entity('v-1')];
    const account = { tests: [vantaTest()], ...images, entities };
    const whole = await poll(account, both);
    expect(named(whole.items)).toEqual([`${testId}:api open`, `${testId}:web closed`]);
    expect(whole.ids).toEqual(['other-test:web', `${testId}:api`]);
    const part = await poll({ ...account, moreEntities: true }, both);
    expect(named(part.items)).toEqual([`${testId}:api open`]);
    expect(part.ids).toEqual([`${testId}:web`, 'other-test:web', `${testId}:api`]);
  });
});

describe('a test that keeps failing', () => {
  const still = { tests: [vantaTest({ latestFlipDate: '2026-11-20T09:00:00.000Z' })], ...images };
  const moment = new Date(now).toISOString();

  test('raises nothing while the same resources fail it, whatever their tag or digest', async () => {
    const { raised } = await poll({ tests: [vantaTest()], ...images });
    expect(raised.every(([, mark]) => /^[0-9a-f]{8}$/.test(mark))).toBe(true);
    const assets = [
      { id: 'a-1', name: 'registry.example.com/images/payments:1.3' },
      { id: 'a-2', name: 'registry.example.com/images/web@sha256:def2' },
    ];
    const again = await poll({ ...still, entities: images.entities.toReversed(), assets }, raised);
    expect(again.items).toEqual([]);
    expect(new Map(again.raised)).toEqual(new Map(raised));
  });

  test('raises the project whose resources changed, as a version of this poll', async () => {
    const { raised } = await poll({ tests: [vantaTest()], ...images });
    const account = {
      ...still,
      entities: [...images.entities, entity('v-5', 'curl:8.1/CVE-2026-9')],
      vulnerabilities: [...images.vulnerabilities, { id: 'v-5', targetId: 'a-1' }],
    };
    const { items, raised: next } = await poll(account, raised);
    expect(named(items)).toEqual([`${testId}:api open`]);
    expect(items[0]?.version).toBe(moment);
    expect(items[0]?.body).toContain('curl');
    expect((await poll(account, next)).items).toEqual([]);
  });

  test('closes the project that has no failing resource left, as a version of this poll', async () => {
    const { raised } = await poll({ tests: [vantaTest()], ...images });
    const { items, ids } = await poll({ ...still, entities: [entity('v-1')] }, raised);
    expect(named(items)).toEqual([`${testId}:web closed`]);
    expect(items[0]?.version).toBe(moment);
    expect(ids).toEqual([`${testId}:api`]);
  });

  test('raises a test the position does not know, and closes its own item once it splits', async () => {
    const unknown = await poll(still);
    expect(named(unknown.items)).toEqual([`${testId}:api open`, `${testId}:web open`]);
    const unsplit = await poll(still, known([testId]));
    expect(named(unsplit.items)).toEqual([
      `${testId}:api open`,
      `${testId}:web open`,
      `${testId} closed`,
    ]);
  });

  test('raises no test stored as history until its resources change', async () => {
    const { items, raised } = await poll(still, [[testId, '']]);
    expect(items).toEqual([]);
    expect((await poll(still, raised)).items).toEqual([]);
    const fewer = await poll({ ...still, entities: [entity('v-1')] }, raised);
    expect(named(fewer.items)).toEqual([`${testId}:web closed`]);
  });

  test('raises nothing while more resources were to read, and what changed once every one was', async () => {
    const { raised } = await poll({ tests: [vantaTest()], ...images });
    const account = {
      ...still,
      entities: [entity('v-1'), entity('v-5', 'curl:8.1/CVE-2026-9')],
      vulnerabilities: [...images.vulnerabilities, { id: 'v-5', targetId: 'a-1' }],
    };
    const part = await poll({ ...account, moreEntities: true }, raised);
    expect(part.items).toEqual([]);
    expect(new Map(part.raised)).toEqual(new Map(raised));
    const whole = await poll(account, part.raised);
    expect(named(whole.items)).toEqual([`${testId}:api open`, `${testId}:web closed`]);
  });

  test('raises a project whose resource moved to another of its images', async () => {
    const both = {
      ...placement,
      places: { ...placement.places, 'registry.example.com/images/jobs': 'api' },
    };
    const account = { ...still, entities: [entity('v-1')] };
    const { raised } = await poll(account, [], { placement: both });
    const assets = [{ id: 'a-1', name: 'registry.example.com/images/jobs:1.2' }];
    const { items } = await poll({ ...account, assets }, raised, { placement: both });
    expect(named(items)).toEqual([`${testId}:api open`]);
  });

  test('leaves the items of a test whose id only starts as its own does', async () => {
    const other = known([`${testId}-nightly`, `${testId}-nightly:web`]);
    const { items, ids } = await poll(still, other);
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`]);
    expect(ids.slice(0, 2)).toEqual(other.map(([id]) => id));
  });

  test('keeps its own item when its projects do not fit in the position', async () => {
    const full = known(Array.from({ length: 79 }, (_unused, index) => `other-test:${index}`));
    const { items } = await poll(still, [...full, [testId, '00000000']]);
    expect(items).toEqual([]);
  });

  test('that was history opens at its flip', async () => {
    const { items } = await poll({ ...still, tests: [vantaTest()], vulnerabilities: [] }, [
      [testId, ''],
    ]);
    expect(named(items)).toEqual([`${testId} open`]);
    expect(items[0]?.version).toBe('2026-11-28T09:00:00.000Z');
  });

  test('that flips while Vanta lists no resource is raised all the same', async () => {
    const { items } = await poll({ tests: [vantaTest()] });
    expect(named(items)).toEqual([`${testId} open`]);
  });

  test('is raised only once its resources were read', async () => {
    const tests = Array.from({ length: entityLimit + 2 }, (_unused, index) => ({
      ...still.tests[0],
      id: `test-${index}`,
    }));
    const { items } = await poll({ ...still, tests, vulnerabilities: [] });
    expect(items).toHaveLength(entityLimit);
  });

  test('raises nothing new when the position is full, so it is not raised at each sweep', async () => {
    const full = known(Array.from({ length: 80 }, (_unused, index) => `other-test:${index}`));
    const { items, raised, reads } = await poll(still, full);
    expect(items).toEqual([]);
    expect(raised).toEqual(full);
    expect(reads).toEqual(['/v1/tests']);
    const long = { ...still, tests: [{ ...still.tests[0], id: 'a'.repeat(149) }] };
    expect((await poll(long)).items).toEqual([]);
  });

  test.each([
    ['lists no resource', { entities: [] }],
    ['lists a resource with no place', { entities: [entity('v-1'), entity('v-9')] }],
    [
      'refuses the list of assets for good',
      { failures: { '/v1/vulnerable-assets': failure('permanent') } },
    ],
  ])('keeps its projects as they are when Vanta %s', async (_name, answer) => {
    const { raised } = await poll({ tests: [vantaTest()], ...images });
    const { items, raised: next } = await poll({ ...still, ...answer }, raised);
    expect(items).toEqual([]);
    expect(new Map(next)).toEqual(new Map(raised));
  });

  test('takes its turn behind the others when it raises nothing, and raises once it has something', async () => {
    const path = `/v1/tests/${testId}/entities`;
    const refused = await poll({ ...still, failures: { [path]: failure('permanent') } }, [
      ['other-test', '00000000'],
    ]);
    expect(refused.ids).toEqual(['other-test', testId]);
    const inside = await poll(still, [], {
      internalRepositories: [
        'registry.example.com/images/payments',
        'registry.example.com/images/web',
      ],
    });
    expect(inside.items).toEqual([]);
    expect(inside.ids).toEqual([testId]);
    const { items } = await poll(still, inside.raised);
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`]);
  });

  test('tells two pull requests of one repository apart', async () => {
    const pulls = (number: number) => ({
      ...still,
      entities: [{ ...entity('p-1', `acme/api#${number}`), responseType: 'Pull request' }],
      vulnerabilities: [],
    });
    const { raised } = await poll(pulls(12), known([testId]));
    const { items } = await poll(pulls(13), raised);
    expect(named(items)).toEqual([`${testId} open`]);
  });

  test('is not read again when it deactivates internal pull requests', async () => {
    const { items, reads } = await poll(still, [], {
      internalPulls: { tests: [testId], reason: 'Internal.' },
    });
    expect(items).toEqual([]);
    expect(reads).toEqual(['/v1/tests']);
  });

  test('is left for a later sweep when Vanta refuses its resources for good, and asked again when it fails for now', async () => {
    const path = `/v1/tests/${testId}/entities`;
    const refused = await poll({ ...still, failures: { [path]: failure('permanent') } });
    expect(refused.failure).toBeUndefined();
    expect(refused.items).toEqual([]);
    const busy = await poll({ ...still, failures: { [path]: failure('temporary') } });
    expect(busy.failure?.retry).toBe('temporary');
  });

  test.each([
    ['stored as history', '', 1],
    ['read without raising anything', 'none', 1],
    ['raised before', '00000000', 0],
  ])(
    'past the read bound, opens when it flips only when no item of it is open: %s',
    async (_name, mark, count) => {
      const busy = Array.from({ length: entityLimit }, (_unused, at) =>
        vantaTest({ id: `test-${at}` }),
      );
      const { items, raised } = await poll({ tests: [...busy, vantaTest()] }, [[testId, mark]]);
      expect(items.filter((item) => item.upstreamId === testId)).toHaveLength(count);
      expect(new Map(raised).get(testId)).toBe(count === 1 ? 'unread' : mark);
    },
  );

  test('is raised with its resources by the next poll when they were not read at its flip', async () => {
    const { items } = await poll(still, [[testId, 'unread']]);
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`, `${testId} closed`]);
  });

  test('is raised and split without closing an item no poll raised', async () => {
    const { items } = await poll(still, [[testId, 'none']]);
    expect(named(items)).toEqual([`${testId}:api open`, `${testId}:web open`]);
  });

  test('is stored by the first sweep as history', async () => {
    const { session } = sessionOf(still);
    const first = await vantaFeeder({ session, now: () => now, placement }).poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    expect(Remembered.parse(JSON.parse(first.value.next)).raised).toEqual([[testId, '']]);
  });

  test('is read after the tests that flipped, the one read longest ago first', async () => {
    const tests = Array.from({ length: entityLimit + 1 }, (_unused, index) =>
      vantaTest({ id: `test-${index}`, latestFlipDate: '2026-11-20T09:00:00.000Z' }),
    );
    const flipped = vantaTest({ id: 'flipped' });
    const order = tests.map((each) => String(each.id)).toReversed();
    const { reads } = await poll({ tests: [...tests, flipped] }, known([...order, 'flipped']));
    expect(reads.filter((path) => path.endsWith('/entities'))).toEqual(
      ['flipped', ...order.slice(0, entityLimit - 1)].map((id) => `/v1/tests/${id}/entities`),
    );
  });
});

describe('the position', () => {
  test('keeps the items while a sweep still has pages', async () => {
    const { ids } = await poll({ tests: [], moreTests: true }, known(['other-test:web']));
    expect(ids).toEqual(['other-test:web']);
  });

  test('keeps the newest 80 of them, and none whose id is too long', async () => {
    const old = Array.from({ length: 80 }, (_unused, index) => `other-test:${index}`);
    const account = { tests: [vantaTest({ id: 'a'.repeat(149) }), vantaTest()], ...images };
    const { items, ids } = await poll(account, known(old));
    expect(items).toHaveLength(4);
    expect(ids).toEqual([...old.slice(2), `${testId}:api`, `${testId}:web`]);
  });

  test('stays within its bound when it is full of the longest ids', async () => {
    const full = known(Array.from({ length: 80 }, (_unused, at) => `${at}`.padEnd(150, 'x')));
    const { ids } = await poll({ tests: [] }, full);
    expect(ids).toHaveLength(80);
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
