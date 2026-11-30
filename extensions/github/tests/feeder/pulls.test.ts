import { feedPosition, Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { pullRequestState, reviewFeeder } from '../../src/feeder/pulls';
import { answer, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Reads a pull request's state through a fake fetcher.
 * @param answers The fetcher's answers.
 * @param target The pull request.
 * @returns The result and what was sent.
 */
async function read(answers: readonly Response[], target = 'octocat/Hello-World#598') {
  const fake = replay(answers);
  const result = await pullRequestState(
    { environment: { GITHUB_TOKEN: new Secret('ghp_token') }, fetch: fake.fetch },
    target,
    signal,
  );
  return { result, sent: fake.sent };
}

describe('pullRequestState', () => {
  test.each([
    ['pulls/open', 'open'],
    ['pulls/closed', 'closed'],
    ['pulls/merged', 'merged'],
  ] as const)('reads the captured %s pull request as %s', async (name, state) => {
    const { result, sent } = await read([await fixture(name)]);
    expect(result).toEqual({ ok: true, value: state });
    expect(new URL(sent[0]?.url ?? '').pathname).toBe('/repos/octocat/Hello-World/pulls/598');
  });

  test('refuses a target that is not owner/name#number without calling GitHub', async () => {
    const { result, sent } = await read([], 'octocat/Hello-World');
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_target_invalid' } });
    expect(sent).toHaveLength(0);
  });

  test('maps an answer of the wrong shape to a bad answer', async () => {
    const { result } = await read([answer(200, { state: 'draft', merged_at: null })]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_bad_answer' } });
  });

  test('passes a vendor failure through', async () => {
    const { result } = await read([await fixture('errors/missing')]);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_github_not_found' } });
  });
});

const repo = 'octocat/Hello-World';

/**
 * Builds a pull request as GitHub lists it: open, from a branch of the repository, changed at a time.
 * @param number Its number.
 * @param fields The fields that differ.
 * @returns The pull request.
 */
function listed(number: number, fields: Record<string, unknown> = {}) {
  return {
    number,
    title: `Change ${number}`,
    body: 'Moves the button.',
    state: 'open',
    merged_at: null,
    updated_at: '2026-01-02T03:04:05Z',
    user: { id: 7 },
    labels: [{ name: 'edgar-review' }],
    requested_reviewers: [],
    head: { repo: { full_name: repo } },
    ...fields,
  };
}

/**
 * Polls the review feeder once through a fake fetcher.
 * @param answers The fetcher's answers.
 * @param options The mount's options.
 * @param at The position to poll from.
 * @returns The page and what was sent.
 */
async function review(
  answers: readonly Response[],
  options: Record<string, unknown> = { review_label: 'edgar-review' },
  at: string | null = null,
) {
  const fake = replay(answers);
  const feeder = reviewFeeder({
    options: { repos: [repo], ...options },
    environment: { GITHUB_TOKEN: new Secret('ghp_token') },
    fetch: fake.fetch,
  });
  const position = at === null ? null : feedPosition.parse(at);
  return { page: await feeder.poll(position, signal), sent: fake.sent };
}

describe('reviewFeeder', () => {
  test('offers each labelled pull request from the repository itself as one item, and drops the rest', async () => {
    const pulls = [
      listed(1),
      listed(2, { labels: [] }),
      listed(3, { head: { repo: { full_name: 'someone/Hello-World' } } }),
      listed(4, { head: { repo: null } }),
    ];
    const { page, sent } = await review([answer(200, pulls)]);
    expect(page.ok && page.value.items).toMatchObject([
      {
        upstreamId: `${repo}#1`,
        key: `${repo}#1`,
        version: '2026-01-02T03:04:05Z',
        author: { id: '7' },
        url: `https://github.com/${repo}/pull/1`,
        state: 'open',
      },
    ]);
    const url = new URL(sent[0]?.url ?? '');
    expect([url.pathname, url.searchParams.get('state')]).toEqual([`/repos/${repo}/pulls`, 'all']);
  });

  test("offers a pull request that asks the token's account for a review, when the mount takes review requests", async () => {
    const pulls = [
      listed(1, { labels: [], requested_reviewers: [{ id: 99 }] }),
      listed(2, { labels: [], requested_reviewers: [{ id: 5 }] }),
    ];
    const { page, sent } = await review([answer(200, pulls), answer(200, { id: 99 })], {
      review_requests: true,
    });
    expect(page.ok && page.value.items.map((item) => item.key)).toEqual([`${repo}#1`]);
    expect(sent.map((each) => new URL(each.url).pathname)).toEqual([
      `/repos/${repo}/pulls`,
      '/user',
    ]);
  });

  test('closes the item of a merged or closed pull request', async () => {
    const pulls = [
      listed(1, { state: 'closed', merged_at: '2026-01-02T03:00:00Z' }),
      listed(2, { state: 'closed' }),
    ];
    const { page } = await review([answer(200, pulls)]);
    expect(page.ok && page.value.items.map((item) => item.state)).toEqual(['merged', 'closed']);
  });

  test('a new push keeps the one item of the pull request and moves only its version', async () => {
    const first = await review([answer(200, [listed(1)])]);
    const pushed = await review([answer(200, [listed(1, { updated_at: '2026-01-02T04:00:00Z' })])]);
    const read = (page: typeof first.page) =>
      page.ok
        ? page.value.items.map(({ upstreamId, key, version }) => [upstreamId, key, version])
        : [];
    expect([...read(first.page), ...read(pushed.page)]).toEqual([
      [`${repo}#1`, `${repo}#1`, '2026-01-02T03:04:05Z'],
      [`${repo}#1`, `${repo}#1`, '2026-01-02T04:00:00Z'],
    ]);
  });

  test('visits the repositories in turn and is complete after the last', async () => {
    const fake = replay([answer(200, []), answer(200, [])]);
    const feeder = reviewFeeder({
      options: { repos: [repo, 'octocat/Spoon-Knife'], review_label: 'edgar-review' },
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: fake.fetch,
    });
    const first = await feeder.poll(null, signal);
    const second = first.ok ? await feeder.poll(first.value.next, signal) : first;
    expect([first.ok && first.value.complete, second.ok && second.value.complete]).toEqual([
      false,
      true,
    ]);
    expect(fake.sent.map((each) => new URL(each.url).pathname)).toEqual([
      `/repos/${repo}/pulls`,
      '/repos/octocat/Spoon-Knife/pulls',
    ]);
  });

  test('maps a list of the wrong shape to a bad answer', async () => {
    const { page } = await review([answer(200, [{ number: 'one' }])]);
    expect(page).toMatchObject({ ok: false, error: { code: 'error_github_bad_answer' } });
  });
});
