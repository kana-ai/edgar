import { describe, expect, test } from 'bun:test';
import { feedPosition, type FeedPosition, type Fetcher, type Priority, Secret } from '@edgar/core';
import { generateKeyPairSync } from 'node:crypto';
import { z } from 'zod';
import {
  commentPageSize,
  githubFeeder,
  maximumEtag,
  overlapMilliseconds,
  pageSize,
} from '../../src/feeder/poll';
import { answer, captured, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/** GitHub's answer when no comment changed. */
const noComments = (): Response => answer(200, []);

/** GitHub's GraphQL answer for issues with no comments and nothing linking to them. */
const noContext = (): Response => answer(200, { data: { repository: {} } });

/**
 * Tells a call for the context of a page's issues from the feed's REST calls.
 * @param url The request's URL.
 * @returns True for a context call.
 */
function asksContext(url: string): boolean {
  return new URL(url).pathname === '/graphql';
}

/**
 * Tells the list of open pull requests the review read asks for, which these tests answer empty.
 * @param url The request's URL.
 * @returns True for that list.
 */
const listsPulls = (url: string): boolean => new URL(url).pathname.endsWith('/pulls');

const repo = 'octocat/Hello-World';

/**
 * Builds a feeder over a fake fetcher.
 * @param answers The fetcher's answers.
 * @param repos The repositories to poll.
 * @returns The feeder and what it sent.
 */
function feederWith(
  answers: readonly (Response | Error)[],
  repos: readonly string[] = [repo],
  contexts: readonly (Response | Error)[] = [],
) {
  const fake = replay(answers);
  const asked = replay([...contexts, ...Array.from({ length: 10 }, noContext)]);
  const fetch: Fetcher = (url, init) =>
    asksContext(url) ? asked.fetch(url, init) : fake.fetch(url, init);
  const feeder = githubFeeder({
    options: { repos, label: 'edgar' },
    environment: { GITHUB_TOKEN: new Secret('ghp_token') },
    fetch: async (url, init) => (listsPulls(url) ? answer(200, []) : fetch(url, init)),
  });
  return { feeder, sent: fake.sent, contexts: asked.sent };
}

/**
 * Makes a position string.
 * @param value The position object.
 * @returns The feed position.
 */
function position(value: unknown): FeedPosition {
  return feedPosition.parse(JSON.stringify(value));
}

/**
 * Builds a plain issue changed at a time.
 * @param number The issue number.
 * @param updated When it last changed.
 * @returns The issue as GitHub lists it.
 */
function issueAt(number: number, updated: string) {
  return {
    number,
    title: 'Example',
    body: null,
    state: 'open',
    updated_at: updated,
    user: null,
    labels: [],
  };
}

/**
 * Builds a time a number of seconds after a fixed start, in GitHub's format.
 * @param seconds The seconds after the start.
 * @returns The time.
 */
function stamp(seconds: number): string {
  return new Date(Date.parse('2026-11-20T10:00:00Z') + seconds * 1000)
    .toISOString()
    .replace('.000', '');
}

/**
 * Builds a fake GitHub that answers the issues list from a list it holds, oldest change first, from `since` on.
 * @param issues The issues it holds; a test may change them between polls.
 * @returns The fetcher.
 */
function listing(issues: ReturnType<typeof issueAt>[]): Fetcher {
  return async (url) => {
    if (asksContext(url)) return noContext();
    if (new URL(url).pathname.endsWith('/issues/comments') || listsPulls(url)) return noComments();
    const query = new URL(url).searchParams;
    const since = Date.parse(query.get('since') ?? '1970-01-01T00:00:00Z');
    const page = Number(query.get('page'));
    const sorted = issues
      .filter((issue) => Date.parse(issue.updated_at) >= since)
      .toSorted((left, right) => Date.parse(left.updated_at) - Date.parse(right.updated_at));
    return answer(200, sorted.slice((page - 1) * pageSize, page * pageSize));
  };
}

/**
 * Polls a feeder until it is complete, changing the source after the first poll.
 * @param fetch The fake GitHub.
 * @param change What changes upstream after the first poll.
 * @returns The issue numbers read and whether the sweep completed within the bound.
 */
async function sweep(fetch: Fetcher, change: () => void = () => undefined) {
  const feeder = githubFeeder({
    options: { repos: [repo] },
    environment: { GITHUB_TOKEN: new Secret('ghp_token') },
    fetch,
  });
  const seen = new Set<string>();
  let at: FeedPosition | null = null;
  for (let poll = 0; poll < 100; poll += 1) {
    const result = await feeder.poll(at, signal);
    if (!result.ok) throw new Error(result.error.code);
    for (const item of result.value.items) seen.add(item.upstreamId);
    if (poll === 0) change();
    if (result.value.complete) return { seen, complete: true };
    at = result.value.next;
  }
  return { seen, complete: false };
}

const sinceAfterSweep = new Date(
  Date.parse('2020-03-07T10:14:54Z') - overlapMilliseconds,
).toISOString();

describe('githubFeeder', () => {
  test('sweeps 25 repositories with the longest names and ETags within the position bound', async () => {
    const repos = Array.from(
      { length: 25 },
      (_, index) => `${'o'.repeat(39)}/${'r'.repeat(98)}${String(index).padStart(2, '0')}`,
    );
    const etag = `W/"${'e'.repeat(maximumEtag - 4)}"`;
    const fetch: Fetcher = async (url) => {
      if (asksContext(url)) return noContext();
      return new URL(url).pathname.endsWith('/issues/comments') || listsPulls(url)
        ? noComments()
        : answer(200, [issueAt(1, stamp(0))], { 'content-type': 'application/json', etag });
    };
    const feeder = githubFeeder({
      options: { repos },
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch,
    });
    let at: FeedPosition | null = null;
    let complete = false;
    for (let poll = 0; poll < 50; poll += 1) {
      const result = await feeder.poll(at, signal);
      if (!result.ok) throw new Error(result.error.code);
      at = result.value.next;
      complete = result.value.complete;
    }
    const kept = z
      .object({ repos: z.array(z.object({ etag: z.string().nullable() })) })
      .parse(JSON.parse(at ?? '{}'));
    expect({ complete, etags: kept.repos.filter((sweep) => sweep.etag === etag).length }).toEqual({
      complete: true,
      etags: 25,
    });
  });

  test('maps the captured page to feed items, dropping pull requests', async () => {
    const { feeder } = feederWith([await fixture('issues'), noComments()]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toEqual([
      {
        upstreamId: 'octocat/Hello-World#596',
        key: 'octocat/Hello-World#596',
        version: '2020-02-19T16:20:02Z',
        author: { id: '1000001', email: undefined },
        requestedBy: { name: 'example-user', email: undefined },
        title: 'The greeting is missing a comma',
        body: 'Seen on the main page today.\n\nSteps: open the readme.',
        labels: ['edgar'],
        url: 'https://github.com/octocat/Hello-World/issues/596',
        state: 'open',
        owner: { name: 'example-user', role: 'creator' },
      },
      expect.objectContaining({ upstreamId: 'octocat/Hello-World#566', labels: [] }),
    ]);
  });

  test('names the author of an issue a person opened, by the name and address GitHub gives', async () => {
    const user = {
      id: 5,
      login: 'ada',
      type: 'User',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
    };
    const bot = { id: 6, login: 'edgar-app[bot]', type: 'Bot', name: null, email: null };
    const { feeder } = feederWith([
      answer(200, [
        { ...issueAt(7, stamp(0)), user },
        { ...issueAt(8, stamp(1)), user: bot },
      ]),
      noComments(),
    ]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => item.requestedBy)).toEqual([
      { name: 'Ada Lovelace', email: 'ada@example.com' },
      undefined,
    ]);
  });

  test('asks for every state, oldest change first, one bounded page, with the label', async () => {
    const { feeder, sent } = feederWith([await fixture('issues'), noComments()]);
    await feeder.poll(null, signal);
    const url = new URL(sent[0]?.url ?? '');
    expect(url.pathname).toBe('/repos/octocat/Hello-World/issues');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      state: 'all',
      sort: 'updated',
      direction: 'asc',
      per_page: String(pageSize),
      page: '1',
      labels: 'edgar',
    });
  });

  test('ends the sweep on a short page and re-covers a two minute overlap next time', async () => {
    const { feeder } = feederWith([await fixture('issues'), noComments()]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.complete).toBe(true);
    expect(JSON.parse(result.value.next)).toEqual({
      turn: 0,
      repos: [
        {
          repo,
          since: sinceAfterSweep,
          newest: null,
          page: 1,
          etag: null,
          comments: sinceAfterSweep,
        },
      ],
    });
  });

  test('keeps the ETag of an unchanged query, sends it, and reads a 304 as an empty complete page', async () => {
    const { feeder, sent } = feederWith([
      await fixture('issues'),
      noComments(),
      await fixture('unchanged'),
      noComments(),
    ]);
    const at = position({
      turn: 0,
      repos: [{ repo, since: sinceAfterSweep, newest: null, page: 1, etag: null }],
    });
    const first = await feeder.poll(at, signal);
    if (!first.ok) throw new Error(first.error.code);
    const etag = (await captured('issues')).headers.etag;
    expect(JSON.parse(first.value.next)).toMatchObject({
      repos: [{ since: sinceAfterSweep, etag }],
    });
    const second = await feeder.poll(first.value.next, signal);
    expect(sent[2]?.headers.get('if-none-match')).toBe(etag ?? 'missing');
    expect(new URL(sent[2]?.url ?? '').searchParams.get('since')).toBe(sinceAfterSweep);
    expect(second).toMatchObject({ ok: true, value: { items: [], complete: true } });
  });

  test('drops an ETag too long to keep in the position', async () => {
    const found = await captured('issues');
    const long = answer(200, found.body, {
      ...found.headers,
      etag: `"${'a'.repeat(maximumEtag)}"`,
    });
    const { feeder } = feederWith([long, noComments()]);
    const at = position({
      turn: 0,
      repos: [{ repo, since: sinceAfterSweep, newest: null, page: 1, etag: null }],
    });
    const result = await feeder.poll(at, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(JSON.parse(result.value.next)).toMatchObject({ repos: [{ etag: null }] });
  });

  test("pages on through a full page that shares the sweep's one timestamp", async () => {
    const one = (await captured('issues')).body;
    const base = z.array(z.looseObject({})).parse(one)[2];
    const issues = Array.from({ length: pageSize }, (_, index) => ({ ...base, number: index + 1 }));
    const { feeder } = feederWith([answer(200, issues)]);
    const at = position({
      turn: 0,
      repos: [{ repo, since: '2020-02-19T16:20:02Z', newest: null, page: 1, etag: null }],
    });
    const result = await feeder.poll(at, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.complete).toBe(false);
    expect(JSON.parse(result.value.next)).toMatchObject({
      turn: 0,
      repos: [{ page: 2, newest: '2020-02-19T16:20:02Z' }],
    });
  });

  test('returns every issue when one changes between two polls and shifts the later pages', async () => {
    const issues = Array.from({ length: 60 }, (_, index) => issueAt(index + 1, stamp(index)));
    const result = await sweep(listing(issues), () => {
      issues[0] = issueAt(1, stamp(600));
    });
    expect(result.complete).toBe(true);
    expect(result.seen.size).toBe(60);
  });

  test('completes a burst of more than a thousand changes within the overlap', async () => {
    const issues = Array.from({ length: 1200 }, (_, index) =>
      issueAt(index + 1, stamp(Math.floor(index / 10))),
    );
    const result = await sweep(listing(issues));
    expect(result.complete).toBe(true);
    expect(result.seen.size).toBe(1200);
  });

  test('advances through a burst of pages that share one timestamp', async () => {
    const issues = Array.from({ length: 120 }, (_, index) => issueAt(index + 1, stamp(0)));
    const result = await sweep(listing(issues));
    expect(result.complete).toBe(true);
    expect(result.seen.size).toBe(120);
  });

  test('visits the repositories in turn and is complete after the last one', async () => {
    const { feeder, sent } = feederWith(
      [await fixture('issues'), noComments(), answer(200, []), noComments()],
      [repo, 'octocat/Spoon-Knife'],
    );
    const first = await feeder.poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    const second = await feeder.poll(first.value.next, signal);
    expect([first.value.complete, second.ok && second.value.complete]).toEqual([false, true]);
    expect(new URL(sent[2]?.url ?? '').pathname).toBe('/repos/octocat/Spoon-Knife/issues');
  });

  test('returns an empty complete page without calling GitHub when no repository is configured', async () => {
    const { feeder, sent } = feederWith([], []);
    expect(await feeder.poll(null, signal)).toMatchObject({
      ok: true,
      value: { items: [], complete: true },
    });
    expect(sent).toHaveLength(0);
  });

  test.each([
    ['text that is not JSON', 'not json'],
    ['an unknown field', JSON.stringify({ turn: 0, repos: [], extra: true })],
    [
      'a repository of dots',
      JSON.stringify({
        turn: 0,
        repos: [{ repo: 'octocat/..', since: null, newest: null, page: 1, etag: null }],
      }),
    ],
  ])('starts over from a position holding %s as from no position', async (_case, text) => {
    const run = async (position: FeedPosition | null) => {
      const { feeder, sent } = feederWith([answer(200, []), noComments()]);
      const result = await feeder.poll(position, signal);
      return { result, paths: sent.map((each) => new URL(each.url).pathname) };
    };
    const fresh = await run(null);
    expect(fresh.result.ok).toBe(true);
    expect(await run(feedPosition.parse(text))).toEqual(fresh);
  });

  test('names as the person an issue belongs to a person assigned to it, else its author, never the token account', async () => {
    const edgar = { id: 42, login: 'edgar-user', type: 'User' };
    const ada = { id: 99, login: 'ada', type: 'User' };
    const author = { id: 5, login: 'alan', type: 'User', name: 'Alan Turing', email: null };
    const bot = { id: 6, login: 'scanner[bot]', type: 'Bot', name: null, email: null };
    const { feeder } = feederWith([
      answer(200, [
        { ...issueAt(7, stamp(0)), user: author, assignees: [edgar, ada] },
        { ...issueAt(8, stamp(1)), user: author, assignees: [edgar] },
        { ...issueAt(9, stamp(2)), user: bot, assignees: [] },
      ]),
      answer(200, { id: 42, login: 'edgar-user' }),
      noComments(),
    ]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => item.owner)).toEqual([
      { name: 'ada', role: 'assignee' },
      { name: 'Alan Turing', role: 'creator' },
      undefined,
    ]);
  });

  test('flags only the issue assigned to the token account, reading that account once', async () => {
    const assigned = {
      ...issueAt(7, stamp(0)),
      assignees: [{ id: 42, login: 'edgar-user', type: 'User' }],
    };
    const other = { ...issueAt(8, stamp(1)), assignees: [{ id: 99, login: 'ada', type: 'User' }] };
    const { feeder, sent } = feederWith([
      answer(200, [assigned, other]),
      answer(200, { id: 42, login: 'edgar-user' }),
      noComments(),
      answer(200, [assigned]),
      noComments(),
    ]);
    const first = await feeder.poll(null, signal);
    const second = await feeder.poll(null, signal);
    if (!first.ok || !second.ok) throw new Error('poll failed');
    expect(
      first.value.items.map((item) => [String(item.upstreamId), item.assignedToEdgar]),
    ).toEqual([
      [`${repo}#7`, true],
      [`${repo}#8`, undefined],
    ]);
    expect(second.value.items[0]?.assignedToEdgar).toBe(true);
    expect(sent.filter((request) => request.url.endsWith('/user'))).toHaveLength(1);
  });

  test("flags an issue assigned to the App's bot when the mount signs in as a GitHub App", async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const fake = replay([
      answer(201, { token: 'ghs_app', expires_at: '2099-01-01T00:00:00Z' }),
      answer(200, [
        { ...issueAt(7, stamp(0)), assignees: [{ id: 77, login: 'edgar-app[bot]', type: 'Bot' }] },
      ]),
      answer(200, { id: 123456, slug: 'edgar-app' }),
      answer(200, { id: 77, login: 'edgar-app[bot]' }),
      noContext(),
      noComments(),
      answer(200, []),
    ]);
    const environment = {
      GITHUB_APP_ID: '123456',
      GITHUB_APP_INSTALLATION_ID: '42',
      GITHUB_APP_PRIVATE_KEY: new Secret(privateKey),
    };
    const feeder = githubFeeder({ options: { repos: [repo] }, environment, fetch: fake.fetch });
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items[0]?.assignedToEdgar).toBe(true);
    expect(fake.sent.map((request) => new URL(request.url).pathname).slice(2, 4)).toEqual([
      '/app',
      '/users/edgar-app%5Bbot%5D',
    ]);
  });

  test.each<[readonly string[], Priority | undefined]>([
    [['priority:urgent'], 'urgent'],
    [['bug', 'Priority:High'], 'high'],
    [['priority:low', 'priority:urgent'], 'urgent'],
    [['priority:low'], 'low'],
    [['priority:normal', 'p1'], undefined],
    [[], undefined],
  ])('reads the labels %p as the feed priority %p', async (labels, expected) => {
    const issue = { ...issueAt(9, stamp(0)), labels: labels.map((name) => ({ name })) };
    const { feeder } = feederWith([answer(200, [issue]), noComments()]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items.map((item) => item.priority)).toEqual([expected]);
  });

  test('reads no account when no issue on the page is assigned', async () => {
    const { feeder, sent } = feederWith([answer(200, [issueAt(9, stamp(0))]), noComments()]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items[0]?.assignedToEdgar).toBe(undefined);
    expect(sent.some((request) => request.url.endsWith('/user'))).toBe(false);
  });

  test('reads the comments on issues and pull requests once the issues are swept, from where the sweep re-covers', async () => {
    const onPull = {
      id: 7001,
      html_url: `https://github.com/${repo}/pull/3#issuecomment-7001`,
      issue_url: `https://api.github.com/repos/${repo}/issues/3`,
      body: '@edgar rename the flag',
      user: { id: 583231 },
      created_at: '2020-03-08T09:00:00Z',
      updated_at: '2020-03-08T09:00:00Z',
    };
    const comments = (await captured('comments')).body;
    const listed = z.array(z.unknown()).parse(comments).concat([onPull]);
    const { feeder, sent } = feederWith([
      await fixture('issues'),
      answer(200, listed),
      answer(200, { id: 42, login: 'edgar-user' }),
    ]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    const url = new URL(sent[1]?.url ?? '');
    expect([url.pathname, url.searchParams.get('since')]).toEqual([
      `/repos/${repo}/issues/comments`,
      sinceAfterSweep,
    ]);
    expect(result.value.comments).toEqual([
      {
        commentId: '596070844',
        on: `${repo}#566`,
        onUrl: `https://github.com/${repo}/issues/566`,
        author: { id: '1000001', email: undefined },
        body: 'Thanks, this helped.',
        url: `https://github.com/${repo}/issues/566#issuecomment-596070844`,
        createdAt: '2020-03-07T10:13:59Z',
        source: 'card',
        addressesOthers: false,
      },
      expect.objectContaining({ commentId: '7001', on: `${repo}#3`, source: 'pull' }),
    ]);
    expect(JSON.parse(result.value.next)).toMatchObject({
      repos: [
        {
          comments: new Date(
            Date.parse('2020-03-08T09:00:00Z') - overlapMilliseconds,
          ).toISOString(),
        },
      ],
    });
  });

  test("tells whether each comment mentions a person other than the token's account, reading the account once", async () => {
    /**
     * Builds a comment on issue 3 with a text.
     * @param id The comment id.
     * @param body The comment's text.
     * @returns The comment as GitHub lists it.
     */
    const said = (id: number, body: string) => ({
      id,
      html_url: `https://github.com/${repo}/issues/3#issuecomment-${id}`,
      issue_url: `https://api.github.com/repos/${repo}/issues/3`,
      body,
      user: { id: 583231 },
      created_at: '2020-03-08T09:00:00Z',
      updated_at: '2020-03-08T09:00:00Z',
    });
    const samples: readonly [string, boolean][] = [
      ["@jf let's discuss this. Where is this coming from?", true],
      ["  @bill  Unless I'm misunderstanding, this changes nothing", true],
      ['@acme/platform thoughts?', true],
      ['@Edgar-User use a 5min timeout instead', false],
      ['@jf and @edgar-user, see this', false],
      ['Use a 5min timeout instead', false],
      ['Mail ops@example.com about it', false],
      ['Add `@Injectable()` to the service', false],
      ['bump `@types/node` to 24', false],
      ['```ts\n@Injectable()\n```\nAdd this', false],
      ['> @jf wrote this\nUse a 5min timeout instead', false],
      ['See npmjs.com/package/@scope/pkg', false],
      ['As medium.com/@author says', false],
      ['Use a 5min timeout instead, cc @bill', false],
    ];
    const listed = samples.map(([body], index) => said(index + 1, body));
    const { feeder, sent } = feederWith([
      answer(200, []),
      answer(200, listed),
      answer(200, { id: 42, login: 'edgar-user' }),
    ]);
    const result = await feeder.poll(null, signal);
    const comments = result.ok ? (result.value.comments ?? []) : [];
    expect(comments.map((comment) => [String(comment.body), comment.addressesOthers])).toEqual(
      samples.map(([body, others]) => [body, others]),
    );
    expect(sent.filter((request) => request.url.endsWith('/user'))).toHaveLength(1);
  });

  test("reads an App's bot login without its [bot] as Edgar's own handle", async () => {
    const mention = {
      id: 7,
      html_url: `https://github.com/${repo}/issues/3#issuecomment-7`,
      issue_url: `https://api.github.com/repos/${repo}/issues/3`,
      body: '@edgar-app use a 5min timeout instead',
      user: { id: 583231 },
      created_at: '2020-03-08T09:00:00Z',
      updated_at: '2020-03-08T09:00:00Z',
    };
    const { feeder } = feederWith([
      answer(200, []),
      answer(200, [mention]),
      answer(200, { id: 77, login: 'edgar-app[bot]' }),
    ]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.comments?.map((comment) => comment.addressesOthers)).toEqual([
      false,
    ]);
  });

  test('fails the page when the account a mention needs cannot be read', async () => {
    const mention = {
      id: 8,
      html_url: `https://github.com/${repo}/issues/3#issuecomment-8`,
      issue_url: `https://api.github.com/repos/${repo}/issues/3`,
      body: '@jf where is this from?',
      user: { id: 583231 },
      created_at: '2020-03-08T09:00:00Z',
      updated_at: '2020-03-08T09:00:00Z',
    };
    const { feeder } = feederWith([answer(200, []), answer(200, [mention]), answer(503, {})]);
    const result = await feeder.poll(null, signal);
    expect(result.ok ? 'read' : result.error.code).toBe('error_github_unavailable');
  });

  test('reads no account for a page of comments that mention nobody, which address nobody', async () => {
    const plain = {
      id: 9,
      html_url: `https://github.com/${repo}/issues/3#issuecomment-9`,
      issue_url: `https://api.github.com/repos/${repo}/issues/3`,
      body: 'Use a 5min timeout instead',
      user: { id: 583231 },
      created_at: '2020-03-08T09:00:00Z',
      updated_at: '2020-03-08T09:00:00Z',
    };
    const { feeder, sent } = feederWith([answer(200, []), answer(200, [plain])]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.comments?.map((comment) => comment.addressesOthers)).toEqual([
      false,
    ]);
    expect(sent.some((request) => request.url.endsWith('/user'))).toBe(false);
  });

  test('adds the reviews asking for changes on its pull requests after the comments of a swept repository', async () => {
    const routed: Fetcher = async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/pulls'))
        return answer(200, [
          { number: 3, updated_at: '2026-11-20T10:05:00Z', head: { ref: 'edgar/run-1' } },
        ]);
      if (path.endsWith('/pulls/3/reviews'))
        return answer(200, [
          {
            id: 12,
            user: { id: 583231 },
            body: 'Please split this.',
            state: 'CHANGES_REQUESTED',
            html_url: `https://github.com/${repo}/pull/3#pullrequestreview-12`,
            submitted_at: '2026-11-20T10:04:00Z',
          },
        ]);
      return answer(200, []);
    };
    const feeder = githubFeeder({
      options: { repos: [repo] },
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: routed,
    });
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.comments).toEqual([
      expect.objectContaining({ commentId: 'review:12', on: `${repo}#3`, source: 'pull' }),
    ]);
  });

  test('stays on a repository while its comments fill a page', async () => {
    const full = Array.from({ length: commentPageSize }, (_, index) => ({
      id: index + 1,
      html_url: `https://github.com/${repo}/issues/1#issuecomment-${index + 1}`,
      issue_url: `https://api.github.com/repos/${repo}/issues/1`,
      body: 'ok',
      user: null,
      created_at: stamp(index),
      updated_at: stamp(index),
    }));
    const { feeder } = feederWith(
      [answer(200, []), answer(200, full)],
      [repo, 'octocat/Spoon-Knife'],
    );
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect([result.value.complete, JSON.parse(result.value.next)]).toMatchObject([
      false,
      { turn: 0, repos: [{ comments: stamp(commentPageSize - 1) }, expect.anything()] },
    ]);
  });

  test('adds the newest comments of each open issue, newest first, and the issues and pull requests linking to it', async () => {
    const issue = {
      ...issueAt(7, stamp(0)),
      body: 'Also see https://github.com/octocat/Hello-World/issues/2',
    };
    const closed = { ...issueAt(8, stamp(1)), state: 'closed' };
    const read = {
      comments: { nodes: [{ body: 'Older.' }, { body: 'Newest: it fails on Safari too.' }] },
      timelineItems: {
        nodes: [
          { source: { url: `https://github.com/${repo}/pull/9` } },
          { subject: { url: 'https://github.com/octocat/Spoon-Knife/issues/4' } },
          { source: { url: 'https://github.com/octocat/Hello-World/issues/2' } },
          { source: {} },
        ],
      },
    };
    const { feeder, contexts } = feederWith(
      [answer(200, [issue, closed]), noComments()],
      [repo],
      [answer(200, { data: { repository: { i7: read } } })],
    );
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.body).toMatchObject({
      variables: { owner: 'octocat', name: 'Hello-World' },
    });
    expect(JSON.stringify(contexts[0]?.body)).toContain('i7: issue(number: 7)');
    expect(JSON.stringify(contexts[0]?.body)).not.toContain('issue(number: 8)');
    expect(result.value.items.map((item) => [item.comments, item.links])).toEqual([
      [
        ['Newest: it fails on Safari too.', 'Older.'],
        [`https://github.com/${repo}/pull/9`, 'https://github.com/octocat/Spoon-Knife/issues/4'],
      ],
      [undefined, undefined],
    ]);
  });

  test('leaves the issues without context when their context answer cannot be read', async () => {
    const { feeder } = feederWith(
      [answer(200, [issueAt(7, stamp(0))]), noComments()],
      [repo],
      [answer(200, { data: { repository: 'none' } })],
    );
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => item.comments)).toEqual([undefined]);
  });

  test('fails the page when the context call fails for any other reason', async () => {
    const { feeder } = feederWith(
      [answer(200, [issueAt(7, stamp(0))]), noComments()],
      [repo],
      [await fixture('errors/limited')],
    );
    expect(await feeder.poll(null, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_rate_limited' },
    });
  });

  test('maps a page of the wrong shape to a bad answer', async () => {
    const { feeder } = feederWith([answer(200, { message: 'not a list' })]);
    expect(await feeder.poll(null, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_bad_answer' },
    });
  });

  test('passes a vendor failure through', async () => {
    const { feeder } = feederWith([await fixture('errors/limited')]);
    expect(await feeder.poll(null, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_rate_limited' },
    });
  });
});

describe('githubFeeder item', () => {
  test('reads one issue of a polled repository by its link or its key, with its context', async () => {
    const { feeder, sent } = feederWith([
      answer(200, issueAt(12, '2026-11-20T10:00:00Z')),
      answer(200, issueAt(12, '2026-11-20T10:00:00Z')),
    ]);
    const read = feeder.item;
    if (read === undefined) throw new Error('the GitHub feeder reads no card');
    const results = [
      await read('https://github.com/octocat/hello-world/issues/12#issuecomment-1', signal),
      await read(`${repo}#12`, signal),
    ];
    expect(sent.map((each) => new URL(each.url).pathname)).toEqual([
      `/repos/${repo}/issues/12`,
      `/repos/${repo}/issues/12`,
    ]);
    expect(results.map((result) => (result.ok ? result.value?.key : result.error.code))).toEqual([
      `${repo}#12`,
      `${repo}#12`,
    ]);
  });

  test('finds no card in a repository it does not poll, in a pull request, or in an issue GitHub does not have', async () => {
    const pull = { ...issueAt(13, '2026-11-20T10:00:00Z'), pull_request: {} };
    const { feeder, sent } = feederWith([answer(200, pull), await fixture('errors/missing')]);
    const read = feeder.item;
    if (read === undefined) throw new Error('the GitHub feeder reads no card');
    const results = [
      await read('acme/elsewhere#1', signal),
      await read(`${repo}#13`, signal),
      await read(`${repo}#14`, signal),
    ];
    expect(results).toEqual([
      { ok: true, value: undefined },
      { ok: true, value: undefined },
      { ok: true, value: undefined },
    ]);
    expect(sent).toHaveLength(2);
  });

  test('reads a long reference made of slashes as no card, in linear time', async () => {
    const { feeder, sent } = feederWith([]);
    const read = feeder.item;
    if (read === undefined) throw new Error('the GitHub feeder reads no card');
    const results = [
      await read(`${'!/'.repeat(50_000)}#x`, signal),
      await read(`${repo}/extra#12`, signal),
    ];
    expect(results).toEqual([
      { ok: true, value: undefined },
      { ok: true, value: undefined },
    ]);
    expect(sent).toHaveLength(0);
  }, 1_000);

  test('passes any other vendor failure of a card read through', async () => {
    const { feeder } = feederWith([await fixture('errors/limited')]);
    expect(await feeder.item?.(`${repo}#12`, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_github_rate_limited' },
    });
  });
});
