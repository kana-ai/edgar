import { describe, expect, test } from 'bun:test';
import {
  feedPosition,
  type FeedPosition,
  type Fetcher,
  type Priority,
  Secret,
  type TicketOwner,
  untrusted,
  upstreamId,
} from '@edgar/core';
import { z } from 'zod';
import { linearFeeder, overlapMilliseconds, pageSize } from '../../src/issues/poll';
import { answer, captured, fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const options = { teams: ['ENG'], label: 'edgar', excludeAssigneeEmails: ['Bot@Example.com'] };

/** Linear's answer for issues with no comments, attachments or linked issues. */
const noContext = (): Response => answer(200, { data: { issues: { nodes: [] } } });

/**
 * Tells a call for the context of a page's issues from the feed's own call.
 * @param init The request.
 * @returns True for a context call.
 */
function asksContext(init: RequestInit): boolean {
  return typeof init.body === 'string' && init.body.includes('query Context');
}

/**
 * Builds a feeder over a fake fetcher; context calls take the context answers, then an empty context.
 * @param answers The fetcher's answers to the feed's own calls.
 * @param contexts The answers to context calls, in order.
 * @returns The feeder, the feed calls it sent, and the context calls.
 */
function feederWith(
  answers: readonly (Response | Error)[],
  contexts: readonly (Response | Error)[] = [],
) {
  const fake = replay(answers);
  const asked = replay([...contexts, ...Array.from({ length: 10 }, noContext)]);
  const fetch: Fetcher = (url, init) =>
    asksContext(init) ? asked.fetch(url, init) : fake.fetch(url, init);
  const feeder = linearFeeder({
    options,
    environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
    fetch,
  });
  return { feeder, sent: fake.sent, contexts: asked.sent };
}

/**
 * Loads the captured page with its second issue completed.
 * @returns The answer.
 */
async function pageWithClosed() {
  const body = z
    .looseObject({
      data: z.looseObject({ issues: z.looseObject({ nodes: z.array(z.looseObject({})) }) }),
    })
    .parse((await captured('feed')).body);
  const nodes = body.data.issues.nodes.map((node, index) =>
    index === 1 ? { ...node, state: { type: 'completed' } } : node,
  );
  return answer(200, { ...body, data: { ...body.data, issues: { ...body.data.issues, nodes } } });
}

/**
 * Loads the captured page and changes its page info.
 * @param pageInfo The page info to put in.
 * @returns The answer.
 */
async function page(pageInfo: {
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}) {
  const body = (await captured('feed')).body;
  const text = JSON.stringify(body).replace(
    '"hasNextPage":true',
    `"hasNextPage":${pageInfo.hasNextPage}`,
  );
  return answer(
    200,
    JSON.parse(
      text.replace('"7d3c1b9e-2f4a-4c8d-b6e5-91a0f2c3d4e5"', JSON.stringify(pageInfo.endCursor)),
    ),
  );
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
 * Loads the captured page with the API key's viewer set to the given user.
 * @param viewer The viewer's id.
 * @returns The answer.
 */
async function pageSeenBy(viewer: string) {
  const body = (await captured('feed')).body;
  const text = JSON.stringify(body).replace(
    '"viewer":{"id":"9a4d2c71-5e3b-4f80-b6a2-1d7c8e9f0a31"}',
    `"viewer":{"id":${JSON.stringify(viewer)}}`,
  );
  return answer(200, JSON.parse(text));
}

describe('linearFeeder', () => {
  test('flags an issue assigned to the API key viewer, and only that one', async () => {
    const { feeder, sent } = feederWith([await pageSeenBy('3e8a1f20-6b4c-4d9e-8f17-2c5a9b0d6e21')]);
    const result = await feeder.poll(null, signal);
    const items = result.ok ? result.value.items : [];
    expect(items.map((entry) => [entry.upstreamId.slice(-2), entry.assignedToEdgar])).toEqual([
      ['01', true],
      ['02', undefined],
    ]);
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0]?.body)).toContain('viewer { id displayName }');
  });

  test('flags no issue when the viewer is assigned none of them', async () => {
    const { feeder } = feederWith([await pageSeenBy('5f6e7d8c-0000-4000-8000-000000000000')]);
    const result = await feeder.poll(null, signal);
    const flags = (result.ok ? result.value.items : []).map((entry) => entry.assignedToEdgar);
    expect(flags).toEqual([undefined, undefined]);
  });

  test("names the email of the person an issue is assigned to, and none for the API key's own user", async () => {
    const { feeder } = feederWith([await pageSeenBy('3e8a1f20-6b4c-4d9e-8f17-2c5a9b0d6e21')]);
    const others = await feederWith([
      await pageSeenBy('5f6e7d8c-0000-4000-8000-000000000000'),
    ]).feeder.poll(null, signal);
    const result = await feeder.poll(null, signal);
    const emails = (page: typeof result) =>
      (page.ok ? page.value.items : []).map((entry) => entry.assigneeEmail);
    expect(emails(result)[0]).toBeUndefined();
    expect(emails(others)[0]).toMatch(/@/);
  });

  test('maps the captured page to feed items, skipping excluded assignees', async () => {
    const { feeder } = feederWith([await fixture('feed')]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items).toEqual([
      {
        upstreamId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01',
        key: 'ENG-101',
        version: '2026-11-20T10:00:03.571Z',
        author: { id: '0c9e2a51-3b7d-4e8f-a1c6-5d2b8f0e7a11', email: 'ada@example.com' },
        requestedBy: { name: 'Ada Lovelace', email: 'ada@example.com' },
        title: 'Export fails on an empty list',
        body: 'Steps: open an empty list and press export.\n\nExpected a file, got an error.',
        labels: ['edgar', 'bug'],
        url: 'https://linear.app/example/issue/ENG-101/export-fails-on-an-empty-list',
        state: 'open',
        priority: 'urgent',
        owner: { name: 'grace@example.com', role: 'assignee' },
        assigneeEmail: 'grace@example.com',
      },
      expect.objectContaining({
        upstreamId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c02',
        key: 'ENG-102',
        body: '',
        state: 'open',
      }),
    ]);
    expect(result.value.complete).toBe(false);
  });

  test.each<[number | undefined, Priority | undefined]>([
    [1, 'urgent'],
    [2, 'high'],
    [3, undefined],
    [4, 'low'],
    [0, undefined],
    [undefined, undefined],
  ])('reads Linear priority %p as the feed priority %p', async (priority, expected) => {
    const body = z
      .looseObject({
        data: z.looseObject({ issues: z.looseObject({ nodes: z.array(z.looseObject({})) }) }),
      })
      .parse((await captured('feed')).body);
    const nodes = body.data.issues.nodes.map(({ priority: _priority, ...node }) =>
      priority === undefined ? node : { ...node, priority },
    );
    const { feeder, sent } = feederWith([
      answer(200, { ...body, data: { ...body.data, issues: { ...body.data.issues, nodes } } }),
    ]);
    const result = await feeder.poll(null, signal);
    expect(result.ok && result.value.items.map((item) => item.priority)).toEqual([
      expected,
      expected,
    ]);
    expect(JSON.stringify(sent[0]?.body)).toContain('priority');
  });

  test('asks for the configured teams and label, newest changes, one bounded page', async () => {
    const { feeder, sent } = feederWith([await fixture('feed')]);
    await feeder.poll(null, signal);
    expect(sent[0]?.body).toMatchObject({
      variables: {
        filter: { team: { key: { in: ['ENG'] } }, labels: { some: { name: { eq: 'edgar' } } } },
        first: pageSize,
        after: null,
      },
    });
  });

  test('pages through a sweep with the same lower bound, then re-covers a two minute overlap', async () => {
    const { feeder, sent } = feederWith([
      await fixture('feed'),
      await page({ hasNextPage: false, endCursor: null }),
    ]);
    const first = await feeder.poll(null, signal);
    if (!first.ok) throw new Error(first.error.code);
    const second = await feeder.poll(first.value.next, signal);
    if (!second.ok) throw new Error(second.error.code);
    expect(sent[1]?.body).toMatchObject({
      variables: { after: '7d3c1b9e-2f4a-4c8d-b6e5-91a0f2c3d4e5' },
    });
    expect(second.value.complete).toBe(true);
    const bound = new Date(
      Date.parse('2026-11-20T10:00:03.571Z') - overlapMilliseconds,
    ).toISOString();
    expect(JSON.parse(second.value.next)).toEqual({
      updatedAfter: bound,
      newest: null,
      after: null,
      comments: { updatedAfter: null, newest: null, after: null },
    });
  });

  test('reads the comments on the fed issues in their own sweep, leaving out its own', async () => {
    const issuesDone = JSON.stringify((await captured('feed')).body).replace(
      '"hasNextPage":true',
      '"hasNextPage":false',
    );
    const body = z.looseObject({ data: z.looseObject({}) }).parse(JSON.parse(issuesDone));
    const viewer = '9a4d2c71-5e3b-4f80-b6a2-1d7c8e9f0a31';
    const node = (id: string, user: { id: string; email: string }) => ({
      id,
      body: '@edgar why this way?',
      url: `https://linear.app/acme/issue/ENG-7/title#comment-${id}`,
      createdAt: '2026-11-20T11:00:00.000Z',
      updatedAt: '2026-11-20T11:00:00.000Z',
      user,
      botActor: null,
      issue: { id: 'issue-7', url: 'https://linear.app/acme/issue/ENG-7/title' },
    });
    const comments = {
      nodes: [
        node('c-1', { id: 'u-1', email: 'lead@example.com' }),
        node('c-2', { id: viewer, email: 'edgar@example.com' }),
      ],
      pageInfo: { hasNextPage: true, endCursor: 'c-2' },
    };
    const { feeder, sent } = feederWith([answer(200, { data: { ...body.data, comments } })]);
    const at = position({ updatedAfter: '2026-11-20T09:00:00.000Z', newest: null, after: null });
    const result = await feeder.poll(at, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(sent[0]?.body).toMatchObject({
      variables: {
        comments: {
          issue: { team: { key: { in: ['ENG'] } } },
          updatedAt: { gt: '2026-11-20T09:00:00.000Z' },
        },
        commentsAfter: null,
      },
    });
    expect(result.value.comments).toEqual([
      {
        commentId: 'c-1',
        on: upstreamId.parse('issue-7'),
        onUrl: 'https://linear.app/acme/issue/ENG-7/title',
        author: { id: 'u-1', email: 'lead@example.com' },
        body: untrusted('@edgar why this way?'),
        url: 'https://linear.app/acme/issue/ENG-7/title#comment-c-1',
        createdAt: '2026-11-20T11:00:00.000Z',
        source: 'card',
      },
    ]);
    expect(result.value.complete).toBe(false);
    expect(JSON.parse(result.value.next)).toMatchObject({
      comments: {
        updatedAfter: '2026-11-20T09:00:00.000Z',
        newest: '2026-11-20T11:00:00.000Z',
        after: 'c-2',
      },
    });
  });

  test('adds the newest comments, attachment links and linked issues of each open issue, asking for open issues only', async () => {
    const context = {
      id: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01',
      comments: {
        nodes: [
          {
            body: 'Newest: it fails on Safari too.',
            createdAt: '2026-11-20T10:00:00.000Z',
            user: null,
          },
          { body: 'Older.', createdAt: '2026-11-19T10:00:00.000Z', user: null },
        ],
      },
      history: { nodes: [] },
      attachments: { nodes: [{ url: 'https://github.com/acme/app/pull/9' }] },
      relations: {
        nodes: [{ relatedIssue: { url: 'https://elsewhere.example/example/issue/ENG-7/title' } }],
      },
      inverseRelations: {
        nodes: [{ issue: { url: 'https://linear.app/example/issue/ENG-8/other' } }],
      },
    };
    const { feeder, contexts } = feederWith(
      [await pageWithClosed()],
      [answer(200, { data: { issues: { nodes: [context] } } })],
    );
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.body).toMatchObject({
      variables: { ids: ['5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01'], first: 1 },
    });
    expect(result.value.items.map((item) => [item.comments, item.links])).toEqual([
      [
        ['Newest: it fails on Safari too.', 'Older.'],
        [
          'https://github.com/acme/app/pull/9',
          'https://linear.app/example/issue/ENG-7/title',
          'https://linear.app/example/issue/ENG-8/other',
        ],
      ],
      [undefined, undefined],
    ]);
  });

  test('leaves the issues without context when their context answer cannot be read', async () => {
    const { feeder } = feederWith(
      [await fixture('feed')],
      [answer(200, { data: { issues: { nodes: 'none' } } })],
    );
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items.map((item) => item.comments)).toEqual([undefined, undefined]);
  });

  test('fails the page when the context call fails for any other reason', async () => {
    const { feeder } = feederWith(
      [await fixture('feed')],
      [await fixture('errors/unauthenticated')],
    );
    expect(await feeder.poll(null, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unauthenticated' },
    });
  });

  test('sends the saved lower bound as an updatedAt filter', async () => {
    const { feeder, sent } = feederWith([await page({ hasNextPage: false, endCursor: null })]);
    const at = position({
      updatedAfter: '2026-11-20T09:00:00.000Z',
      newest: null,
      after: null,
    });
    await feeder.poll(at, signal);
    expect(sent[0]?.body).toMatchObject({
      variables: { filter: { updatedAt: { gt: '2026-11-20T09:00:00.000Z' } } },
    });
  });

  test('ends the sweep on a repeated cursor', async () => {
    const { feeder } = feederWith([await fixture('feed')]);
    const at = position({
      updatedAfter: null,
      newest: null,
      after: '7d3c1b9e-2f4a-4c8d-b6e5-91a0f2c3d4e5',
    });
    const result = await feeder.poll(at, signal);
    expect(result).toMatchObject({ ok: true, value: { complete: true } });
  });

  test('reads a sweep longer than any page bound to its end, keeping its lower bound', async () => {
    const total = 25;
    const filters: string[] = [];
    const fetch: Fetcher = async (_url, init) => {
      if (asksContext(init)) return noContext();
      const body: unknown = JSON.parse(typeof init.body === 'string' ? init.body : '{}');
      const variables = z
        .object({ variables: z.object({ after: z.string().nullable(), filter: z.unknown() }) })
        .parse(body).variables;
      filters.push(JSON.stringify(variables.filter));
      const after = variables.after;
      const index = after === null ? 1 : Number(after.slice(1)) + 1;
      const node = {
        id: `issue-${index}`,
        title: 'Example',
        description: null,
        url: `https://linear.app/example/issue/ENG-${index}`,
        updatedAt: new Date(Date.parse('2026-11-20T10:00:00.000Z') - index * 1000).toISOString(),
        state: { type: 'started' },
        creator: null,
        assignee: null,
        labels: { nodes: [] },
      };
      const pageInfo = { hasNextPage: index < total, endCursor: `c${index}` };
      return answer(200, { data: { viewer: { id: 'me' }, issues: { nodes: [node], pageInfo } } });
    };
    const feeder = linearFeeder({
      options: {},
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch,
    });
    const seen: string[] = [];
    let at: FeedPosition | null = null;
    for (let poll = 0; poll < total; poll += 1) {
      const result = await feeder.poll(at, signal);
      if (!result.ok) throw new Error(result.error.code);
      seen.push(...result.value.items.map((item) => item.upstreamId));
      expect(result.value.complete).toBe(poll === total - 1);
      at = result.value.next;
    }
    expect(seen).toHaveLength(total);
    expect(filters).toEqual(Array.from({ length: total }, () => '{}'));
    const bound = new Date(
      Date.parse('2026-11-20T09:59:59.000Z') - overlapMilliseconds,
    ).toISOString();
    expect(JSON.parse(at ?? '{}')).toMatchObject({ updatedAfter: bound, after: null });
  });

  test.each([
    ['text that is not JSON', 'not json'],
    [
      'an unknown field',
      JSON.stringify({ updatedAfter: null, newest: null, after: null, extra: 1 }),
    ],
    ['a bad time', JSON.stringify({ updatedAfter: 'yesterday', newest: null, after: null })],
  ])('starts over from a position holding %s as from no position', async (_case, text) => {
    const run = async (position: FeedPosition | null) => {
      const { feeder, sent } = feederWith([await page({ hasNextPage: false, endCursor: null })]);
      const result = await feeder.poll(position, signal);
      return { result, paths: sent.map((each) => new URL(each.url).pathname) };
    };
    const fresh = await run(null);
    expect(fresh.result.ok).toBe(true);
    expect(await run(feedPosition.parse(text))).toEqual(fresh);
  });

  test.each([
    [
      'its creator, by name',
      { id: 'person', email: 'alan@example.com', name: 'Alan' },
      'Fix it.',
      { name: 'Alan', email: 'alan@example.com' },
    ],
    [
      'its creator, by address when Linear gives no name',
      { id: 'person', email: 'alan@example.com' },
      'Fix it.',
      { name: 'alan@example.com', email: 'alan@example.com' },
    ],
    [
      'whoever asked in chat, on a card Edgar filed itself',
      { id: 'me', email: 'edgar@example.com' },
      'Fix it.\n\nAsked in chat by ana@example.com.',
      { name: 'ana@example.com', email: 'ana@example.com' },
    ],
    [
      'nobody, on a card Edgar filed itself with no chat line',
      { id: 'me', email: 'edgar@example.com' },
      'Fix it.',
      undefined,
    ],
    [
      'nobody, on a card a person wrote that only quotes the chat line',
      { id: 'person', email: 'alan@example.com', name: 'Alan' },
      'Asked in chat by eve@example.com.',
      { name: 'Alan', email: 'alan@example.com' },
    ],
  ])('names as whose request a card is %s', async (_case, creator, description, requestedBy) => {
    const node = {
      id: 'issue-1',
      title: 'Example',
      description,
      url: 'https://linear.app/example/issue/ENG-1',
      updatedAt: '2026-11-20T10:00:00.000Z',
      state: { type: 'started' },
      creator,
      assignee: null,
      labels: { nodes: [] },
    };
    const pageInfo = { hasNextPage: false, endCursor: null };
    const { feeder } = feederWith([
      answer(200, { data: { viewer: { id: 'me' }, issues: { nodes: [node], pageInfo } } }),
    ]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items[0]?.requestedBy).toEqual(requestedBy);
  });

  const alan = { id: 'alan', email: 'alan@example.com', name: 'Alan' };
  test.each([
    [
      'its assignee, by name',
      { id: 'ana', email: 'ana@example.com', name: 'Ana' },
      alan,
      { name: 'Ana', role: 'assignee' } satisfies TicketOwner,
    ],
    [
      'its assignee, by address when Linear gives no name',
      { id: 'ana', email: 'ana@example.com' },
      alan,
      { name: 'ana@example.com', role: 'assignee' } satisfies TicketOwner,
    ],
    [
      'its creator, when Edgar holds the card',
      { id: 'me', email: 'edgar@example.com' },
      alan,
      { name: 'Alan', role: 'creator' } satisfies TicketOwner,
    ],
    [
      'its creator, when nobody holds the card',
      null,
      alan,
      { name: 'Alan', role: 'creator' } satisfies TicketOwner,
    ],
    [
      'nobody, on a card Edgar filed and holds',
      { id: 'me', email: 'edgar@example.com' },
      { id: 'me', email: 'edgar@example.com' },
      undefined,
    ],
  ])('names as the person a card belongs to %s', async (_case, assignee, creator, owner) => {
    const node = {
      id: 'issue-1',
      title: 'Example',
      description: 'Fix it.',
      url: 'https://linear.app/example/issue/ENG-1',
      updatedAt: '2026-11-20T10:00:00.000Z',
      state: { type: 'started' },
      creator,
      assignee,
      labels: { nodes: [] },
    };
    const pageInfo = { hasNextPage: false, endCursor: null };
    const { feeder } = feederWith([
      answer(200, { data: { viewer: { id: 'me' }, issues: { nodes: [node], pageInfo } } }),
    ]);
    const result = await feeder.poll(null, signal);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.value.items[0]?.owner).toEqual(owner);
  });

  const ada = { id: 'ada', email: 'ada@example.com', name: 'Ada' };
  const me = { id: 'me', email: 'edgar@example.com', name: 'EDGAR' };
  const asked = { body: 'Hey @edgar please fix this', createdAt: '2026-11-20T09:00:00.000Z' };
  test.each([
    [
      'the person who assigned it to Edgar, over its creator',
      [
        { createdAt: '2026-11-20T08:00:00.000Z', actor: me, toAssignee: { id: 'other' } },
        { createdAt: '2026-11-20T07:00:00.000Z', actor: ada, toAssignee: { id: 'me' } },
      ],
      [],
      { name: 'Ada', email: 'ada@example.com' },
      '2026-11-20T07:00:00.000Z',
    ],
    [
      'the person who asked Edgar for work, when Edgar took the card itself',
      [
        { createdAt: '2026-11-20T06:00:00.000Z', actor: ada, toAssignee: { id: 'me' } },
        { createdAt: '2026-11-20T10:00:00.000Z', actor: me, toAssignee: { id: 'me' } },
      ],
      [
        {
          ...asked,
          createdAt: '2026-11-20T08:00:00.000Z',
          user: { id: 'eve', email: 'eve@example.com' },
        },
        { ...asked, user: { id: 'bob', email: 'bob@example.com', name: 'Bob' } },
        { body: 'Thanks', createdAt: '2026-11-20T09:30:00.000Z', user: ada },
      ],
      { name: 'Bob', email: 'bob@example.com' },
      '2026-11-20T06:00:00.000Z',
    ],
    [
      'its creator, when Edgar took the card itself and nobody asked',
      [{ createdAt: '2026-11-20T10:00:00.000Z', actor: me, toAssignee: { id: 'me' } }],
      [{ ...asked, user: me }],
      { name: 'Alan', email: 'alan@example.com' },
      undefined,
    ],
    [
      'the first of two people who handed it over, so a hand-back to restart keeps who asked',
      [
        { createdAt: '2026-11-20T07:00:00.000Z', actor: ada, toAssignee: { id: 'me' } },
        {
          createdAt: '2026-11-20T09:00:00.000Z',
          actor: { id: 'bob', email: 'bob@example.com', name: 'Bob' },
          toAssignee: { id: 'me' },
        },
      ],
      [],
      { name: 'Ada', email: 'ada@example.com' },
      '2026-11-20T09:00:00.000Z',
    ],
    [
      'its creator, when an automation with no person behind it assigned it to Edgar',
      [{ createdAt: '2026-11-20T10:00:00.000Z', actor: null, toAssignee: { id: 'me' } }],
      [],
      { name: 'Alan', email: 'alan@example.com' },
      undefined,
    ],
    [
      'its creator, when nobody handed it over',
      [{ createdAt: '2026-11-20T10:00:00.000Z', actor: null, toAssignee: { id: 'other' } }],
      [],
      { name: 'Alan', email: 'alan@example.com' },
      undefined,
    ],
  ])(
    'names as whose request a card is %s, and when a person last handed it over',
    async (_case, history, comments, requestedBy, handedAt) => {
      const node = {
        id: 'issue-1',
        title: 'Example',
        description: 'Fix it.',
        url: 'https://linear.app/example/issue/ENG-1',
        updatedAt: '2026-11-20T10:00:00.000Z',
        state: { type: 'started' },
        creator: { id: 'alan', email: 'alan@example.com', name: 'Alan' },
        assignee: { id: 'me', email: 'edgar@example.com' },
        labels: { nodes: [] },
      };
      const pageInfo = { hasNextPage: false, endCursor: null };
      const read = {
        id: 'issue-1',
        comments: { nodes: comments },
        history: { nodes: history },
        attachments: { nodes: [] },
        relations: { nodes: [] },
        inverseRelations: { nodes: [] },
      };
      const viewer = { id: 'me', displayName: 'edgar' };
      const { feeder, contexts } = feederWith(
        [answer(200, { data: { viewer, issues: { nodes: [node], pageInfo } } })],
        [answer(200, { data: { issues: { nodes: [read] } } })],
      );
      const result = await feeder.poll(null, signal);
      if (!result.ok) throw new Error(result.error.code);
      expect(result.value.items[0]?.requestedBy).toEqual(requestedBy);
      expect(result.value.items[0]?.handedAt).toBe(handedAt);
      expect(JSON.stringify(contexts[0]?.body)).toContain('history(first: 50)');
    },
  );

  test('rebuilds a link on linear.app and keeps an issue without a creator as unknown', async () => {
    const body = (await captured('feed')).body;
    const text = JSON.stringify(body)
      .replace(
        'https://linear.app/example/issue/ENG-101',
        'https://elsewhere.example/example/issue/ENG-101',
      )
      .replace(
        '{"id":"0c9e2a51-3b7d-4e8f-a1c6-5d2b8f0e7a11","email":"ada@example.com","name":"Ada Lovelace"}',
        'null',
      );
    const { feeder } = feederWith([answer(200, JSON.parse(text))]);
    const result = await feeder.poll(null, signal);
    expect(result).toMatchObject({
      ok: true,
      value: {
        items: [
          {
            url: 'https://linear.app/example/issue/ENG-101/export-fails-on-an-empty-list',
            author: { id: 'unknown', email: undefined },
          },
          {},
        ],
      },
    });
  });

  test('maps an answer of the wrong shape to a bad answer', async () => {
    const { feeder } = feederWith([answer(200, { data: { issues: { nodes: 'none' } } })]);
    expect(await feeder.poll(null, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_bad_answer' },
    });
  });

  test('passes a vendor failure through', async () => {
    const { feeder } = feederWith([await fixture('errors/unauthenticated')]);
    expect(await feeder.poll(null, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unauthenticated' },
    });
  });
});

/**
 * Builds Linear's answer to a read of one card: the captured page's first issue, or none.
 * @param found Whether Linear finds the issue.
 * @returns The answer.
 */
async function cardAnswer(found: boolean) {
  const body = z
    .looseObject({
      data: z.looseObject({
        viewer: z.looseObject({}),
        issues: z.looseObject({ nodes: z.array(z.looseObject({})) }),
      }),
    })
    .parse((await captured('feed')).body);
  const nodes = found ? body.data.issues.nodes.slice(0, 1) : [];
  return answer(200, { data: { viewer: body.data.viewer, issues: { nodes } } });
}

describe('linearFeeder item', () => {
  test('reads one issue by its link, its short key or its id, whatever the mount filters say', async () => {
    const { feeder, sent } = feederWith([
      await cardAnswer(true),
      await cardAnswer(true),
      await cardAnswer(true),
    ]);
    const read = feeder.item;
    if (read === undefined) throw new Error('the Linear feeder reads no card');
    const results = [
      await read('https://linear.app/example/issue/ENG-101/export-fails-on-an-empty-list', signal),
      await read('eng-101', signal),
      await read('5B1F7C2E-8D3A-4F6B-9C21-0A7E4D9B1C01', signal),
    ];
    const byKey = { team: { key: { eq: 'ENG' } }, number: { eq: 101 } };
    expect(sent.map((each) => each.body)).toEqual([
      expect.objectContaining({ variables: { filter: byKey } }),
      expect.objectContaining({ variables: { filter: byKey } }),
      expect.objectContaining({
        variables: { filter: { id: { eq: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01' } } },
      }),
    ]);
    expect(results.map((result) => (result.ok ? result.value?.key : result.error.code))).toEqual([
      'ENG-101',
      'ENG-101',
      'ENG-101',
    ]);
    expect(results[0]).toMatchObject({
      ok: true,
      value: { upstreamId: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01', state: 'open' },
    });
  });

  test('finds no card for words that name no issue, without a call, nor for an issue Linear does not have', async () => {
    const { feeder, sent } = feederWith([await cardAnswer(false)]);
    const read = feeder.item;
    if (read === undefined) throw new Error('the Linear feeder reads no card');
    const words = await read('the login page', signal);
    const gone = await read('ENG-999', signal);
    expect([words, gone]).toEqual([
      { ok: true, value: undefined },
      { ok: true, value: undefined },
    ]);
    expect(sent).toHaveLength(1);
  });

  test('passes a vendor failure of a card read through', async () => {
    const { feeder } = feederWith([await fixture('errors/unauthenticated')]);
    expect(await feeder.item?.('ENG-101', signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_unauthenticated' },
    });
  });
});

/** The API key's user in the comment mapping tests. */
const edgarViewer: { readonly id: string; readonly displayName?: string } = {
  id: 'me-1',
  displayName: 'edgar-bot',
};

/**
 * Builds a Linear comment node on a card.
 * @param id The comment id.
 * @param body The comment's text.
 * @param assignee The card's assignee id, or null.
 * @returns The node.
 */
function node(id: string, body: string, assignee: string | null) {
  return {
    id,
    body,
    url: `https://linear.app/acme/issue/ENG-7/title#comment-${id}`,
    createdAt: '2026-11-20T11:00:00.000Z',
    updatedAt: '2026-11-20T11:00:00.000Z',
    user: { id: 'u-1', email: 'lead@example.com' },
    botActor: null,
    issue: {
      id: 'issue-7',
      url: 'https://linear.app/acme/issue/ENG-7/title',
      assignee: assignee === null ? null : { id: assignee, email: `${assignee}@example.com` },
    },
  };
}

/**
 * Polls once over an answer holding no issues and the given comments.
 * @param nodes The comment nodes.
 * @param assigned Whether the mount sets assigned to me.
 * @param seenBy The API key's user Linear answers with.
 * @param watched The cards EDGAR runs still work on or wait on.
 * @returns The poll result and what was sent.
 */
async function pollWith(
  nodes: readonly unknown[],
  assigned: boolean = true,
  seenBy: typeof edgarViewer = edgarViewer,
  watched: readonly string[] = [],
) {
  const data = {
    viewer: seenBy,
    issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    comments: { nodes, pageInfo: { hasNextPage: false, endCursor: null } },
  };
  const fake = replay([answer(200, { data })]);
  const feeder = linearFeeder({
    options: assigned ? { assigned: 'me' } : {},
    environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
    fetch: fake.fetch,
  });
  const cards = watched.map((id) => upstreamId.parse(id));
  return { result: await feeder.poll(null, signal, cards), sent: fake.sent };
}

describe('linearFeeder on a mount that takes the cards assigned to its user', () => {
  test('asks Linear only for the cards assigned to its user, in any team, and for comments on every card', async () => {
    const { sent } = await pollWith([]);
    expect(sent[0]?.body).toMatchObject({
      variables: { filter: { assignee: { isMe: { eq: true } } }, comments: { issue: {} } },
    });
    expect(JSON.stringify(sent[0]?.body)).toContain('"comments":{"issue":{}}');
  });

  test.each([
    ['an @handle and a work word', '@edgar-bot please fix this', true],
    [
      'a link to its profile and a work word',
      'https://linear.app/acme/profiles/edgar-bot can you take this?',
      true,
    ],
    ['an @handle and a question only', '@edgar-bot why does this fail?', false],
    ['a work word but no mention', 'someone please fix this', false],
    ['a longer handle', '@edgar-bottle please fix this', false],
  ])(
    'on an unassigned card, keeps a comment with %s only as a request to adopt',
    async (_case, body, adopt) => {
      const { result } = await pollWith([node('c-1', body, null)]);
      const comments = result.ok ? result.value.comments : undefined;
      expect(comments).toEqual(
        adopt ? [expect.objectContaining({ commentId: 'c-1', adopt: true })] : [],
      );
    },
  );

  test('keeps every comment on a card already assigned to its user, never flagged to adopt', async () => {
    const { result } = await pollWith([
      node('c-1', '@edgar-bot please fix this', 'me-1'),
      node('c-2', 'looks good', 'me-1'),
    ]);
    const comments = result.ok ? (result.value.comments ?? []) : [];
    expect(comments.map((comment) => [comment.commentId, comment.adopt])).toEqual([
      ['c-1', undefined],
      ['c-2', undefined],
    ]);
  });

  test('never flags a comment to adopt on a mount that selects by team or label', async () => {
    const { result } = await pollWith([node('c-1', '@edgar-bot please fix this', null)], false);
    const comments = result.ok ? (result.value.comments ?? []) : [];
    expect(comments.map((comment) => [comment.commentId, comment.adopt])).toEqual([
      ['c-1', undefined],
    ]);
  });

  test('tells who has the card each comment is on: its user, a person, or nobody', async () => {
    const { result } = await pollWith(
      [node('c-1', 'thanks', 'me-1'), node('c-2', 'thanks', 'ana-1'), node('c-3', 'thanks', null)],
      false,
    );
    const comments = result.ok ? (result.value.comments ?? []) : [];
    expect(comments.map((comment) => [comment.commentId, comment.holder])).toEqual([
      ['c-1', { kind: 'edgar' }],
      [
        'c-2',
        { kind: 'person', person: { name: 'ana-1@example.com', email: 'ana-1@example.com' } },
      ],
      ['c-3', { kind: 'nobody' }],
    ]);
  });
});

/** A card Edgar handed to a person, as the feed reads it. */
const handedIssue = {
  id: 'issue-7',
  identifier: 'ENG-7',
  title: 'Approve the payment change',
  description: null,
  url: 'https://linear.app/acme/issue/ENG-7/title',
  updatedAt: '2026-11-20T11:00:00.000Z',
  state: { type: 'started' },
  creator: { id: 'ana-1', email: 'ana@acme.dev' },
  assignee: { id: 'ana-1', email: 'ana@acme.dev' },
  labels: { nodes: [] },
};

describe('linearFeeder on the cards EDGAR runs still work on or wait on', () => {
  test('starts a sweep from its lower bound again when the watched cards changed mid-sweep, so the old cursor never skips a card under the new filter', async () => {
    const data = (page: number) => {
      const more = { hasNextPage: true, endCursor: `p-${page}` };
      return {
        viewer: edgarViewer,
        issues: { nodes: [], pageInfo: more },
        comments: { nodes: [], pageInfo: more },
      };
    };
    const { feeder, sent } = feederWith([1, 2, 3].map((page) => answer(200, { data: data(page) })));
    const since = '2026-11-20T09:00:00.000Z';
    const at = position({ updatedAfter: since, newest: null, after: null });
    const cards = (ids: readonly string[]) => ids.map((id) => upstreamId.parse(id));
    const first = await feeder.poll(at, signal, cards(['issue-7']));
    if (!first.ok) throw new Error(first.error.code);
    const same = await feeder.poll(first.value.next, signal, cards(['issue-7']));
    if (!same.ok) throw new Error(same.error.code);
    await feeder.poll(same.value.next, signal, cards(['issue-7', 'issue-9']));
    const pages = sent.map((each) => z.object({ variables: z.unknown() }).parse(each.body));
    expect(pages[1]?.variables).toMatchObject({ after: 'p-1', commentsAfter: 'p-1' });
    expect(JSON.parse(same.value.next)).toMatchObject({ after: 'p-2' });
    expect(pages[2]?.variables).toMatchObject({
      after: null,
      commentsAfter: null,
      filter: { updatedAt: { gt: since } },
    });
  });

  test('asks Linear for those cards and their comments by id, besides the mount filter, in the same page', async () => {
    const { sent } = await pollWith([], true, edgarViewer, ['issue-7', 'issue-9']);
    const watched = { id: { in: ['issue-7', 'issue-9'] } };
    expect(sent[0]?.body).toMatchObject({
      variables: {
        filter: { or: [{ assignee: { isMe: { eq: true } } }, watched] },
        comments: { issue: { or: [{}, watched] } },
      },
    });
  });

  test('spells a mount filter of several conditions as an explicit and beside those cards, for issues and for comments', async () => {
    const fake = replay([
      answer(200, {
        data: {
          viewer: edgarViewer,
          issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
          comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
        },
      }),
    ]);
    const feeder = linearFeeder({
      options: { teams: ['ENG'], label: 'edgar', assigned: 'me' },
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    });
    await feeder.poll(null, signal, [upstreamId.parse('issue-7')]);
    const team = { team: { key: { in: ['ENG'] } } };
    const label = { labels: { some: { name: { eq: 'edgar' } } } };
    const watched = { id: { in: ['issue-7'] } };
    expect(fake.sent[0]?.body).toMatchObject({
      variables: {
        filter: { or: [{ and: [team, label, { assignee: { isMe: { eq: true } } }] }, watched] },
        comments: { issue: { or: [{ and: [team, label] }, watched] } },
      },
    });
  });

  test("hears an approval answered on a card handed to a person, on a mount that takes only its user's cards", async () => {
    const { result } = await pollWith([node('c-1', 'approve', 'ana-1')], true, edgarViewer, [
      'issue-7',
    ]);
    const comments = result.ok ? (result.value.comments ?? []) : [];
    expect(comments.map((comment) => [comment.commentId, comment.on, comment.adopt])).toEqual([
      ['c-1', 'issue-7', undefined],
    ]);
  });

  test('hears a close of a card handed to a person', async () => {
    const closed = { ...handedIssue, state: { type: 'completed' } };
    const data = {
      viewer: edgarViewer,
      issues: { nodes: [closed], pageInfo: { hasNextPage: false, endCursor: null } },
      comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    };
    const fake = replay([answer(200, { data })]);
    const feeder = linearFeeder({
      options: { assigned: 'me' },
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    });
    const result = await feeder.poll(null, signal, [upstreamId.parse('issue-7')]);
    const items = result.ok ? result.value.items : [];
    expect(items.map((item) => [String(item.upstreamId), item.state])).toEqual([
      ['issue-7', 'closed'],
    ]);
    expect(fake.sent[0]?.body).toMatchObject({
      variables: {
        filter: { or: [{ assignee: { isMe: { eq: true } } }, { id: { in: ['issue-7'] } }] },
      },
    });
  });

  test("takes only its user's cards and the watched ones on a mount that takes its user's cards, whatever else Linear answers", async () => {
    const card = (
      id: string,
      assignee: { readonly id: string; readonly email: string } | null,
      updatedAt = handedIssue.updatedAt,
    ) => ({ ...handedIssue, id, identifier: `ENG-${id}`, assignee, updatedAt });
    const own = card('issue-1', { id: 'me-1', email: 'edgar@acme.dev' });
    const person = card(
      'issue-2',
      { id: 'ana-1', email: 'ana@acme.dev' },
      '2026-11-20T12:00:00.000Z',
    );
    const unassigned = card('issue-3', null);
    const watchedCard = card('issue-7', { id: 'ana-1', email: 'ana@acme.dev' });
    const data = {
      viewer: edgarViewer,
      issues: {
        nodes: [own, person, unassigned, watchedCard],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
      comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    };
    const fake = replay([answer(200, { data }), noContext()]);
    const feeder = linearFeeder({
      options: { assigned: 'me' },
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    });
    const result = await feeder.poll(null, signal, [upstreamId.parse('issue-7')]);
    const items = result.ok ? result.value.items : [];
    expect(items.map((item) => [String(item.upstreamId), item.assignedToEdgar])).toEqual([
      ['issue-1', true],
      ['issue-7', undefined],
    ]);
    expect(result.ok ? result.value.complete : undefined).toBe(true);
    const bound = new Date(Date.parse(person.updatedAt) - overlapMilliseconds).toISOString();
    expect(JSON.parse(result.ok ? result.value.next : '{}')).toMatchObject({ updatedAfter: bound });
  });

  test("leaves out a watched card assigned to an excluded email on a mount that takes its user's cards", async () => {
    const data = {
      viewer: edgarViewer,
      issues: { nodes: [handedIssue], pageInfo: { hasNextPage: false, endCursor: null } },
      comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    };
    const fake = replay([answer(200, { data })]);
    const feeder = linearFeeder({
      options: { assigned: 'me', excludeAssigneeEmails: [handedIssue.assignee.email] },
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    });
    const result = await feeder.poll(null, signal, [upstreamId.parse(handedIssue.id)]);
    expect(result.ok ? result.value.items : undefined).toEqual([]);
  });

  test('keeps every card Linear answers on a mount that selects by team or label, whoever it is assigned to', async () => {
    const person = { ...handedIssue, id: 'issue-2', identifier: 'ENG-2' };
    const data = {
      viewer: edgarViewer,
      issues: { nodes: [person], pageInfo: { hasNextPage: false, endCursor: null } },
      comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    };
    const fake = replay([answer(200, { data }), noContext()]);
    const feeder = linearFeeder({
      options: { teams: ['ENG'] },
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    });
    const result = await feeder.poll(null, signal, []);
    const items = result.ok ? result.value.items : [];
    expect(items.map((item) => String(item.upstreamId))).toEqual(['issue-2']);
  });

  test('still leaves out a comment on a card handed to a person when no EDGAR run works on it', async () => {
    const { result, sent } = await pollWith([node('c-1', 'approve', 'ana-1')], true, edgarViewer, [
      'issue-9',
    ]);
    expect(result.ok ? result.value.comments : undefined).toEqual([]);
    const { sent: plain } = await pollWith([]);
    expect(JSON.stringify(plain[0]?.body)).not.toContain('"in"');
    expect(sent).toHaveLength(1);
  });
});

describe('linearFeeder comment threads and mentions', () => {
  /**
   * Polls comments on a mount that selects by team or label and reads the fields the engine tells talk by.
   * @param nodes The comment nodes.
   * @param seenBy The API key's user Linear answers with.
   * @returns Each kept comment's id, thread and whether it addresses others.
   */
  async function talkFieldsOf(nodes: readonly unknown[], seenBy: typeof edgarViewer = edgarViewer) {
    const { result } = await pollWith(nodes, false, seenBy);
    return (result.ok ? (result.value.comments ?? []) : []).map((mapped) => ({
      commentId: mapped.commentId,
      thread: mapped.thread,
      addressesOthers: mapped.addressesOthers,
    }));
  }

  /**
   * Polls one comment and reads the fields the engine tells talk by.
   * @param comment The comment node.
   * @param seenBy The API key's user Linear answers with.
   * @returns The comment's thread and whether it addresses others.
   */
  async function talkFields(comment: unknown, seenBy: typeof edgarViewer = edgarViewer) {
    const [mapped] = await talkFieldsOf([comment], seenBy);
    return { thread: mapped?.thread, addressesOthers: mapped?.addressesOthers };
  }

  /**
   * Builds a reply node under a thread's first comment.
   * @param id The reply's id.
   * @param body The reply's text.
   * @param first The thread's first comment: its text and its author's id, or null for an integration.
   * @returns The node.
   */
  function replyUnder(id: string, body: string, first: { body: string; user: string | null }) {
    const user = first.user === null ? null : { id: first.user };
    return { ...node(id, body, null), parent: { body: first.body, user } };
  }

  test("asks Linear for the text and the author of each comment's thread", async () => {
    const { sent } = await pollWith([]);
    expect(JSON.stringify(sent[0]?.body)).toContain('parent { body user { id } }');
  });

  test("counts a follow-up in a thread a person started by asking Edgar, after Edgar's reply there, as Edgar's thread", async () => {
    const asked = '@edgar-bot do X';
    const edgarReply = { ...replyUnder('c-2', 'Done.', { body: asked, user: 'u-1' }) };
    const fromEdgar = { ...edgarReply, user: { id: 'me-1', email: 'edgar@example.com' } };
    const fields = await talkFieldsOf([
      node('c-1', asked, null),
      fromEdgar,
      replyUnder('c-3', 'also Y', { body: asked, user: 'u-1' }),
    ]);
    expect(fields).toEqual([
      { commentId: 'c-1', thread: undefined, addressesOthers: false },
      {
        commentId: 'c-3',
        thread: { startedByEdgar: true, firstComment: untrusted(asked) },
        addressesOthers: false,
      },
    ]);
  });

  test.each([
    ['Edgar started', { body: 'Which client?', user: 'me-1' }, true],
    [
      'a person started by linking Edgar',
      { body: 'https://linear.app/acme/profiles/edgar-bot hi', user: 'u-2' },
      true,
    ],
    ['a person started', { body: 'Where is this from?', user: 'u-2' }, false],
    ['an integration started', { body: 'Deploy failed', user: null }, false],
  ])('tells a reply in a thread %s', async (_case, first, startedByEdgar) => {
    const reply = replyUnder('c-1', 'This comes from the sql audit', first);
    expect((await talkFields(reply)).thread).toEqual({
      startedByEdgar,
      firstComment: untrusted(first.body),
    });
  });

  test('gives no thread for a comment that starts one, or when Linear sends no parent field', async () => {
    const starts = { ...node('c-1', 'Use a 5min timeout instead', null), parent: null };
    expect((await talkFields(starts)).thread).toBe(undefined);
    expect((await talkFields(node('c-1', 'Use a 5min timeout instead', null))).thread).toBe(
      undefined,
    );
  });

  test("leaves the thread unknown for a reply that mentions Edgar's user, or when Linear names no handle for it", async () => {
    const first = { body: 'Where is this from?', user: 'u-2' };
    expect((await talkFields(replyUnder('c-1', '@edgar-bot fix it', first))).thread).toBe(
      undefined,
    );
    const unnamed = await talkFields(replyUnder('c-1', 'also Y', first), { id: 'me-1' });
    expect(unnamed.thread).toBe(undefined);
    const byEdgar = { body: 'Which client?', user: 'me-1' };
    expect(
      (await talkFields(replyUnder('c-1', 'the new one', byEdgar), { id: 'me-1' })).thread,
    ).toEqual({ startedByEdgar: true, firstComment: untrusted('Which client?') });
  });

  test.each([
    ['an @handle of a person', "@jf let's discuss this. Where is this coming from?", true],
    [
      'an @handle and two spaces',
      "  @bill  Unless I'm misunderstanding, this changes nothing",
      true,
    ],
    ["a link to a person's profile", 'https://linear.app/acme/profiles/jf thoughts?', true],
    [
      "a markdown link to a person's profile",
      '[@jf](https://linear.app/acme/profiles/jf) thoughts?',
      true,
    ],
    ['a person and Edgar', '@jf and @edgar-bot, see this', false],
    ["Edgar's own @handle", '@edgar-bot use a 5min timeout instead', false],
    ["a link to Edgar's profile", 'https://linear.app/acme/profiles/edgar-bot fix it', false],
    ['no mention', 'Use a 5min timeout instead', false],
    ['an email address', 'Mail ops@example.com about it', false],
    ['a decorator in a code span', 'Add `@Injectable()` to the service', false],
    ['a package in a code span', 'bump `@types/node` to 24', false],
    ['a decorator opening a code fence', '```ts\n@Injectable()\n```\nAdd this', false],
    ['a quoted mention', '> @jf wrote this\nUse a 5min timeout instead', false],
    ['a scoped package link', 'See npmjs.com/package/@scope/pkg', false],
    ['an author link', 'As medium.com/@author says', false],
    ['a mention after the words', 'Use a 5min timeout instead, cc @bill', false],
  ])('tells a comment with %s addresses others or not', async (_case, body, others) => {
    expect((await talkFields(node('c-1', body, null))).addressesOthers).toBe(others);
  });

  test("leaves who a comment addresses unknown when Linear names no handle for Edgar's user", async () => {
    const comment = node('c-1', '@jf where is this from?', null);
    expect((await talkFields(comment, { id: 'me-1' })).addressesOthers).toBe(undefined);
  });
});
