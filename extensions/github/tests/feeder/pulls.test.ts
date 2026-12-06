import { describe, expect, test } from 'bun:test';
import { feedPosition, Secret, untrusted, upstreamId, type FeedItem } from '@edgar/core';
import { z } from 'zod';
import { reviewFeeder } from '../../src/feeder/pulls';
import { reviewRequestMarker } from '../../src/forge/comments';
import { answer, captured, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const repository = 'octocat/Hello-World';

const head = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

const listedPulls = z.array(z.looseObject({}));

const listedComments = z.array(
  z.looseObject({ user: z.looseObject({ id: z.int(), type: z.string() }) }),
);

/** EDGAR's own account, as `/user` names it for a token. */
const edgar = { id: 4000099, login: 'example-bot' };

/**
 * Loads the captured pull requests: an open one from a branch of the repository that asks octocat for a review, and a merged one that asks the `reviewers` team.
 * @returns The open one and the merged one.
 */
async function capturedPulls() {
  const [open, merged] = listedPulls.parse((await captured('pulls/listed')).body);
  if (open === undefined || merged === undefined) throw new Error('the fixture holds two');
  return { open, merged };
}

/**
 * Builds the open captured pull request with some fields changed.
 * @param fields The fields that differ.
 * @returns The pull request.
 */
async function openPull(fields: Record<string, unknown> = {}) {
  return { ...(await capturedPulls()).open, ...fields };
}

/**
 * Loads the captured comments with each body replaced: a person's on the open pull request, a person's on a plain issue, and a bot's on the merged pull request.
 * @param bodies The bodies, in that order.
 * @param user Who wrote the first comment instead, if someone else did.
 * @returns The comments as GitHub lists them.
 */
async function comments(bodies: readonly string[], user?: Record<string, unknown>) {
  const read = listedComments.parse((await captured('pulls/comments')).body);
  const ordered = [read[1], read[2], read[0]];
  return ordered.map((comment, index) => ({
    ...comment,
    body: bodies[index] ?? '',
    ...(index === 0 && user !== undefined ? { user: { ...comment?.user, ...user } } : {}),
  }));
}

/**
 * Polls the review feeder through a fake fetcher, which answers the read of an offered open pull request's reviews, after the answers given, with none.
 * @param answers The fetcher's answers.
 * @param options The mount's options.
 * @param at The position to poll from.
 * @returns The page and the paths and queries asked for.
 */
async function review(
  answers: readonly Response[],
  options: Record<string, unknown> = { review_label: 'edgar-review' },
  at: string | null = null,
) {
  const fake = replay([...answers, answer(200, [])]);
  const feeder = reviewFeeder({
    options: { repos: [repository], ...options },
    environment: { GITHUB_TOKEN: new Secret('ghp_token') },
    fetch: fake.fetch,
  });
  const position = at === null ? null : feedPosition.parse(at);
  const page = await feeder.poll(position, signal);
  const sent = fake.sent.map((each) => new URL(each.url));
  return { page, paths: sent.map((url) => url.pathname), sent };
}

/**
 * The key and request of each item of a page.
 * @param page The polled page.
 * @returns The keys and requests, empty on a failure.
 */
function requests(page: Awaited<ReturnType<typeof review>>['page']) {
  return page.ok ? page.value.items.map((item: FeedItem) => [item.key, item.request]) : [];
}

const labelled = { labels: [{ name: 'edgar-review' }] };

describe('reviewFeeder', () => {
  test('offers a labelled pull request from the repository itself, its head commit as its request and its branch, after reading who pushed it', async () => {
    const pull = await openPull(labelled);
    const { page, paths, sent } = await review([
      answer(200, [pull]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      await fixture('pulls/commit'),
    ]);
    expect(page.ok && page.value.items).toMatchObject([
      {
        upstreamId: `${repository}#1347`,
        key: `${repository}#1347`,
        version: '2026-12-01T13:11:32Z',
        author: { id: '1000001' },
        url: `https://github.com/${repository}/pull/1347`,
        state: 'open',
        request: head,
        branch: 'greeting',
      },
    ]);
    expect(paths).toEqual([
      `/repos/${repository}/pulls`,
      '/user',
      `/repos/${repository}/issues/comments`,
      `/repos/${repository}/pulls/comments`,
      `/repos/${repository}/commits/${head}`,
      `/repos/${repository}/pulls/1347/reviews`,
    ]);
    expect(sent[0]?.searchParams.get('state')).toBe('all');
  });

  test("offers a pull request that asks the token's account for a review, when the mount takes review requests", async () => {
    const { open } = await capturedPulls();
    const other = { ...open, number: 2, requested_reviewers: [{ id: 5 }] };
    const { page } = await review(
      [
        answer(200, [open, other]),
        answer(200, { id: 583231, login: 'octocat' }),
        answer(200, []),
        answer(200, []),
        await fixture('pulls/commit'),
      ],
      { review_requests: true },
    );
    expect(requests(page)).toEqual([[`${repository}#1347`, head]]);
  });

  test('offers a pull request that asks one of the review teams for a review, and not one asking another team', async () => {
    const { merged } = await capturedPulls();
    const asked = { ...merged, state: 'open', merged_at: null };
    const commit = (await captured('pulls/commit')).body;
    const poll = (teams: readonly string[]) =>
      review(
        [
          answer(200, [asked]),
          answer(200, edgar),
          answer(200, []),
          answer(200, []),
          answer(200, commit),
        ],
        { review_teams: teams },
      );
    expect(requests((await poll(['reviewers'])).page)).toEqual([
      [`${repository}#1346`, 'b2c3d4e5f60718293a4b5c6d7e8f901234567890'],
    ]);
    const other = await review([answer(200, [asked]), answer(200, []), answer(200, [])], {
      review_teams: ['security'],
    });
    expect([requests(other.page), other.paths.length]).toEqual([[], 3]);
  });

  test("offers a pull request whose comment mentions EDGAR's account asking for a review, the comment as its request, and ignores a mention on a plain issue and a bot's", async () => {
    const { page, paths, sent } = await review(
      [
        answer(200, [await openPull()]),
        answer(200, { id: 4000099, login: 'example-bot[bot]' }),
        answer(
          200,
          await comments(['@example-bot review', '@example-bot review', '@example-bot review']),
        ),
        answer(200, []),
      ],
      { review_mentions: true },
    );
    expect(requests(page)).toEqual([[`${repository}#1347`, 'comment:7000000001']]);
    expect(paths).toEqual([
      `/repos/${repository}/pulls`,
      '/user',
      `/repos/${repository}/issues/comments`,
      `/repos/${repository}/pulls/comments`,
      `/repos/${repository}/pulls/1347/reviews`,
    ]);
    expect(sent[2]?.searchParams.get('since')).not.toBeNull();
  });

  test('reads a mention on its first line that is neither blank nor quoted, in any case, and ignores a quoted one and a longer line', async () => {
    const asked = async (body: string) =>
      requests(
        (
          await review(
            [
              answer(200, [await openPull()]),
              answer(200, edgar),
              answer(200, await comments([body])),
              answer(200, []),
            ],
            { review_mentions: true },
          )
        ).page,
      ).length;
    expect([
      await asked('\n> earlier words\n\n  @Example-Bot   REVIEW  \nthanks'),
      await asked('> @example-bot review\n\nI agree with this.'),
      await asked('Looks good.\n@example-bot review'),
      await asked('@example-bot review the footer too'),
      await asked('@example-botx review'),
    ]).toEqual([1, 0, 0, 0, 0]);
  });

  test("ignores a mention written by EDGAR's own account, and one by a bot", async () => {
    const poll = async (user: Record<string, unknown>) =>
      requests(
        (
          await review(
            [
              answer(200, [await openPull()]),
              answer(200, edgar),
              answer(200, await comments(['@example-bot review'], user)),
              answer(200, []),
            ],
            { review_mentions: true },
          )
        ).page,
      );
    expect([
      await poll({ id: edgar.id, login: edgar.login }),
      await poll({ id: 6, login: 'helper[bot]', type: 'Bot' }),
    ]).toEqual([[], []]);
  });

  test("counts EDGAR's own comment with the review-request marker as a new request with mentions off, so a labelled commit already reviewed is reviewed again, and not its own comment without the marker", async () => {
    const poll = async (body: string) =>
      requests(
        (
          await review([
            answer(200, [await openPull(labelled)]),
            answer(200, edgar),
            answer(200, await comments([body], { id: edgar.id, login: edgar.login })),
            answer(200, []),
            await fixture('pulls/commit'),
          ])
        ).page,
      );
    expect([
      await poll(`A review was asked for from a card.\n\n${reviewRequestMarker}`),
      await poll('A review was asked for from a card.'),
    ]).toEqual([
      [[`${repository}#1347`, `${head} comment:7000000001`]],
      [[`${repository}#1347`, head]],
    ]);
  });

  test('keeps a mention on later polls, so a request that waits for a running review is offered again', async () => {
    const pull = await openPull();
    const first = await review(
      [
        answer(200, [pull]),
        answer(200, edgar),
        answer(200, await comments(['@example-bot review'])),
        answer(200, []),
      ],
      { review_mentions: true },
    );
    if (!first.page.ok) throw new Error(first.page.error.code);
    const second = await review(
      [answer(200, [pull]), answer(200, edgar), answer(200, []), answer(200, [])],
      { review_mentions: true },
      first.page.value.next,
    );
    expect(requests(second.page)).toEqual([[`${repository}#1347`, 'comment:7000000001']]);
    expect(second.sent[2]?.searchParams.get('since')).toBe('2026-11-30T23:46:31.000Z');
  });

  test("starts no review of EDGAR's own push on a labelled pull request, unless a new mention asks for one", async () => {
    const pull = await openPull(labelled);
    const commit = z.looseObject({}).parse((await captured('pulls/commit')).body);
    const pushed = { ...commit, author: { id: edgar.id } };
    const quiet = await review([
      answer(200, [pull]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      answer(200, pushed),
    ]);
    const asked = await review(
      [
        answer(200, [pull]),
        answer(200, edgar),
        answer(200, await comments(['@example-bot review'])),
        answer(200, []),
        answer(200, pushed),
      ],
      { review_label: 'edgar-review', review_mentions: true },
    );
    expect([requests(quiet.page), requests(asked.page)]).toEqual([
      [],
      [[`${repository}#1347`, 'comment:7000000001']],
    ]);
  });

  test('offers an open draft a person asked to have reviewed, and no open draft nobody asked about', async () => {
    const asked = await openPull({ ...labelled, draft: true });
    const quiet = await openPull({ number: 5, draft: true });
    const { page } = await review([
      answer(200, [asked, quiet]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      await fixture('pulls/commit'),
    ]);
    expect(requests(page)).toEqual([[`${repository}#1347`, head]]);
  });

  test('offers an open draft whose comment asks EDGAR for a review, the comment as its request', async () => {
    const draft = await openPull({ draft: true });
    const { page } = await review(
      [
        answer(200, [draft]),
        answer(200, edgar),
        answer(200, await comments(['@example-bot review'])),
        answer(200, []),
      ],
      { review_mentions: true },
    );
    expect(requests(page)).toEqual([[`${repository}#1347`, 'comment:7000000001']]);
  });

  test("starts no review of EDGAR's own push on a labelled open draft", async () => {
    const draft = await openPull({ ...labelled, draft: true });
    const commit = z.looseObject({}).parse((await captured('pulls/commit')).body);
    const { page } = await review([
      answer(200, [draft]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      answer(200, { ...commit, author: { id: edgar.id } }),
    ]);
    expect(requests(page)).toEqual([]);
  });

  test('offers an open draft again for a mention kept from an earlier poll, while it waits', async () => {
    const draft = await openPull({ draft: true });
    const first = await review(
      [
        answer(200, [draft]),
        answer(200, edgar),
        answer(200, await comments(['@example-bot review'])),
        answer(200, []),
      ],
      { review_mentions: true },
    );
    if (!first.page.ok) throw new Error(first.page.error.code);
    const second = await review(
      [answer(200, [draft]), answer(200, edgar), answer(200, []), answer(200, [])],
      { review_mentions: true },
      first.page.value.next,
    );
    expect(requests(second.page)).toEqual([[`${repository}#1347`, 'comment:7000000001']]);
  });

  test('offers a handed pull request from a fork, so its run says why it is not reviewed, without reading who pushed it, and closes the item of a closed draft', async () => {
    const pulls = [
      await openPull({ ...labelled, number: 2, draft: true, state: 'closed' }),
      await openPull({
        ...labelled,
        number: 3,
        head: { ref: 'x', sha: head, repo: { full_name: 'someone/Hello-World' } },
      }),
      await openPull({ ...labelled, number: 4, head: { ref: 'x', sha: head, repo: null } }),
    ];
    const { page, paths } = await review([answer(200, pulls), answer(200, []), answer(200, [])]);
    expect(page.ok && page.value.items.map((item) => [item.key, item.state, item.request])).toEqual(
      [
        [`${repository}#2`, 'closed', head],
        [`${repository}#3`, 'open', head],
        [`${repository}#4`, 'open', head],
      ],
    );
    expect(paths).toEqual([
      `/repos/${repository}/pulls`,
      `/repos/${repository}/issues/comments`,
      `/repos/${repository}/pulls/comments`,
    ]);
  });

  test("tells who a comment on a pull request addresses only once the token's account was read", async () => {
    const said = await comments(['@jf where is this from?', 'Thanks.', 'Thanks.']);
    const unread = await review([answer(200, []), answer(200, said), answer(200, [])]);
    const read = await review(
      [answer(200, []), answer(200, edgar), answer(200, said), answer(200, [])],
      { review_mentions: true },
    );
    /**
     * Reads the first comment a polled page hands on.
     * @param page The page.
     * @returns The comment, or undefined on a failure.
     */
    const first = (page: typeof read.page) => (page.ok ? page.value.comments?.[0] : undefined);
    expect(first(unread.page)).toMatchObject({ body: '@jf where is this from?' });
    expect(first(unread.page)?.addressesOthers).toBe(undefined);
    expect(first(read.page)?.addressesOthers).toBe(true);
  });

  test('closes the item of a merged or closed pull request', async () => {
    const pulls = [
      await openPull({ ...labelled, state: 'closed', merged_at: '2026-01-02T03:00:00Z' }),
      await openPull({ ...labelled, number: 2, state: 'closed' }),
    ];
    const { page } = await review([answer(200, pulls), answer(200, []), answer(200, [])]);
    expect(page.ok && page.value.items.map((item) => item.state)).toEqual(['merged', 'closed']);
  });

  test('closes the item of a merged or closed pull request that nothing hands over any more, so a review that waits on it is cancelled', async () => {
    const pulls = [
      await openPull({ state: 'closed', merged_at: '2026-01-02T03:00:00Z' }),
      await openPull({ number: 2, state: 'closed' }),
      await openPull({ number: 3 }),
    ];
    const { page } = await review([answer(200, pulls), answer(200, []), answer(200, [])]);
    expect(page.ok && page.value.items.map((item) => [item.key, item.state])).toEqual([
      [`${repository}#1347`, 'merged'],
      [`${repository}#2`, 'closed'],
    ]);
  });

  test("starts no second review of EDGAR's own push on a pull request its label and a kept mention hand over, and starts one for a mention found after it", async () => {
    const pull = await openPull(labelled);
    const commit = z.looseObject({}).parse((await captured('pulls/commit')).body);
    const pushed = { ...commit, author: { id: edgar.id } };
    const options = { review_label: 'edgar-review', review_mentions: true };
    const mentions = await comments(['@example-bot review']);
    const first = await review(
      [
        answer(200, [pull]),
        answer(200, edgar),
        answer(200, mentions),
        answer(200, []),
        await fixture('pulls/commit'),
      ],
      options,
    );
    if (!first.page.ok) throw new Error(first.page.error.code);
    const later = async (found: readonly unknown[]) =>
      requests(
        (
          await review(
            [
              answer(200, [pull]),
              answer(200, edgar),
              answer(200, found),
              answer(200, []),
              answer(200, pushed),
            ],
            options,
            first.page.ok ? first.page.value.next : null,
          )
        ).page,
      );
    const again = mentions.map((each, index) => (index === 0 ? { ...each, id: 7000000002 } : each));
    expect([requests(first.page), await later(mentions), await later(again)]).toEqual([
      [[`${repository}#1347`, `${head} comment:7000000001`]],
      [],
      [[`${repository}#1347`, 'comment:7000000002']],
    ]);
  });

  test('a new push keeps the one item of the pull request and moves its version and request', async () => {
    const commit = (await captured('pulls/commit')).body;
    const first = await review([
      answer(200, [await openPull(labelled)]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      answer(200, commit),
    ]);
    const moved = await openPull({
      ...labelled,
      updated_at: '2026-12-01T14:00:00Z',
      head: { ref: 'greeting', sha: 'c'.repeat(40), repo: { full_name: repository } },
    });
    const pushed = await review([
      answer(200, [moved]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      answer(200, commit),
    ]);
    const read = (page: typeof first.page) =>
      page.ok
        ? page.value.items.map(({ upstreamId, version, request }) => [upstreamId, version, request])
        : [];
    expect([...read(first.page), ...read(pushed.page)]).toEqual([
      [`${repository}#1347`, '2026-12-01T13:11:32Z', head],
      [`${repository}#1347`, '2026-12-01T14:00:00Z', 'c'.repeat(40)],
    ]);
  });

  test("hands on each person's comment on a pull request, so a reply reaches the review waiting on it, but not a mention asking for a review or a comment on a plain issue", async () => {
    const { page } = await review(
      [
        answer(200, []),
        answer(200, edgar),
        answer(200, await comments(['Apply F1 F3', 'On an issue', 'Thanks'])),
        answer(200, []),
      ],
      { review_mentions: true },
    );
    expect(page.ok && page.value.comments?.map((each) => [String(each.on), each.source])).toEqual([
      [`${repository}#1347`, 'pull'],
      [`${repository}#1346`, 'pull'],
    ]);
    const mentioned = await review(
      [
        answer(200, []),
        answer(200, edgar),
        answer(200, await comments(['@example-bot review'])),
        answer(200, []),
      ],
      { review_mentions: true },
    );
    expect(
      mentioned.page.ok && mentioned.page.value.comments?.map((each) => String(each.on)),
    ).toEqual([`${repository}#1346`]);
  });

  test("hands on a reply in a line comment's thread with the comment it answers, on its pull request, and not a comment that starts a thread", async () => {
    const [started] = z
      .array(z.looseObject({}))
      .parse((await captured('forge/reviews/comments')).body);
    const reply = z.looseObject({}).parse((await captured('forge/reviews/reply')).body);
    const moved = (comment: Record<string, unknown> | undefined, id: number) => ({
      ...comment,
      html_url: `https://github.com/${repository}/pull/1347#discussion_r${id}`,
      pull_request_url: `https://api.github.com/repos/${repository}/pulls/1347`,
    });
    const { page, sent } = await review(
      [
        answer(200, []),
        answer(200, edgar),
        answer(200, []),
        answer(200, [moved(started, 90000001), moved(reply, 90000003)]),
      ],
      { review_mentions: true },
    );
    expect(page.ok && page.value.comments).toEqual([
      {
        commentId: 'reply:90000003',
        on: upstreamId.parse(`${repository}#1347`),
        onUrl: `https://github.com/${repository}/pull/1347`,
        author: { id: '1000002', email: undefined },
        body: untrusted('Done in the next commit.'),
        url: `https://github.com/${repository}/pull/1347#discussion_r90000003`,
        createdAt: '2026-11-29T03:41:10Z',
        source: 'pull',
        replyTo: '90000001',
      },
    ]);
    expect(sent[3]?.searchParams.get('since')).toBe(sent[2]?.searchParams.get('since') ?? '');
    expect(sent[3]?.searchParams.get('direction')).toBe('asc');
  });

  test("hands on the text of a review on an offered pull request, such as the author's Apply all, with the comments, and never EDGAR's own review", async () => {
    const [base] = z
      .array(z.looseObject({ user: z.looseObject({}) }))
      .parse((await captured('forge/reviews/listed')).body);
    if (base === undefined) throw new Error('the fixture holds one review');
    const at = (id: number, user: number) => ({
      ...base,
      id,
      user: { ...base.user, id: user },
      body: 'Apply all',
      html_url: `https://github.com/${repository}/pull/1347#pullrequestreview-${id}`,
      submitted_at: new Date().toISOString(),
    });
    const { page } = await review([
      answer(200, [await openPull(labelled)]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      await fixture('pulls/commit'),
      answer(200, [at(81, 1000001), at(82, edgar.id)]),
    ]);
    expect(
      page.ok &&
        page.value.comments?.map((each) => [each.commentId, String(each.on), each.author.id]),
    ).toEqual([['review:81', `${repository}#1347`, '1000001']]);
  });

  test('stays on a repository while its comments page on, and moves on once they are read', async () => {
    const page = await comments(['Thanks.']);
    const full = Array.from({ length: 100 }, () => page[0]);
    const fake = replay([
      answer(200, []),
      answer(200, edgar),
      answer(200, full),
      answer(200, []),
      answer(200, []),
      answer(200, []),
      answer(200, []),
    ]);
    const feeder = reviewFeeder({
      options: { repos: [repository, 'octocat/Spoon-Knife'], review_mentions: true },
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: fake.fetch,
    });
    const first = await feeder.poll(null, signal);
    const second = first.ok ? await feeder.poll(first.value.next, signal) : first;
    expect([first.ok && first.value.complete, second.ok && second.value.complete]).toEqual([
      false,
      false,
    ]);
    expect(fake.sent.map((each) => new URL(each.url).pathname)).toEqual([
      `/repos/${repository}/pulls`,
      '/user',
      `/repos/${repository}/issues/comments`,
      `/repos/${repository}/pulls/comments`,
      `/repos/${repository}/pulls`,
      `/repos/${repository}/issues/comments`,
      `/repos/${repository}/pulls/comments`,
    ]);
  });

  test('visits the repositories in turn and is complete after the last, from a position written before mentions too', async () => {
    const fake = replay(Array.from({ length: 6 }, () => answer(200, [])));
    const feeder = reviewFeeder({
      options: { repos: [repository, 'octocat/Spoon-Knife'], review_label: 'edgar-review' },
      environment: { GITHUB_TOKEN: new Secret('ghp_token') },
      fetch: fake.fetch,
    });
    const first = await feeder.poll(feedPosition.parse('{"turn":0}'), signal);
    const second = first.ok ? await feeder.poll(first.value.next, signal) : first;
    expect([first.ok && first.value.complete, second.ok && second.value.complete]).toEqual([
      false,
      true,
    ]);
    expect(fake.sent.map((each) => new URL(each.url).pathname)).toEqual([
      `/repos/${repository}/pulls`,
      `/repos/${repository}/issues/comments`,
      `/repos/${repository}/pulls/comments`,
      '/repos/octocat/Spoon-Knife/pulls',
      '/repos/octocat/Spoon-Knife/issues/comments',
      '/repos/octocat/Spoon-Knife/pulls/comments',
    ]);
  });

  test('maps a list or a commit of the wrong shape to a bad answer', async () => {
    const list = await review([answer(200, [{ number: 'one' }])]);
    const commit = await review([
      answer(200, [await openPull(labelled)]),
      answer(200, edgar),
      answer(200, []),
      answer(200, []),
      answer(200, { author: 'someone' }),
    ]);
    expect([list.page, commit.page]).toMatchObject([
      { ok: false, error: { code: 'error_github_bad_answer' } },
      { ok: false, error: { code: 'error_github_bad_answer' } },
    ]);
  });
});
