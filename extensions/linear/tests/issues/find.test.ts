import { describe, expect, test } from 'bun:test';
import { marker, operationId, Secret } from '@edgar/core';
import { recordId, skewMilliseconds } from '../../src/issues/find';
import { linearTracker } from '../../src/issues/write';
import { z } from 'zod';
import { answer, captured, fixture, owed, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

const operation = operationId('row-1', 1);

const CommentsAnswer = z.object({
  data: z.object({
    issue: z.object({
      comments: z.object({
        nodes: z.tuple([z.object({ id: z.string(), body: z.string(), user: z.unknown() })]),
      }),
    }),
  }),
});

/**
 * Builds a tracker over a fake fetcher.
 * @param answers The fetcher's answers.
 * @returns The tracker and what it sent.
 */
function trackerWith(answers: readonly (Response | Error)[]) {
  const fake = replay(answers);
  return {
    tracker: linearTracker({
      environment: { LINEAR_API_KEY: new Secret('lin_api_key') },
      fetch: fake.fetch,
    }),
    sent: fake.sent,
  };
}

describe('commentId', () => {
  test('names the id a comment write is created under before it is sent, the one its read-back finds', () => {
    const { tracker } = trackerWith([]);
    expect(tracker.commentId?.(owed(`comment:${operation}`, 'Done.'))).toBe(recordId(operation));
  });
});

describe('recordId', () => {
  test('derives the same version 4 UUID from the same operation id', () => {
    expect(recordId(operation)).toBe(recordId(operation));
    expect(recordId(operation)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(recordId(operation)).not.toBe(recordId(operationId('row-1', 2)));
  });
});

describe('linearTracker.find', () => {
  test('says a comment is absent when no comment since the write was queued has its record id, and asks by that id alone', async () => {
    const { tracker, sent } = trackerWith([await fixture('comments')]);
    const result = await tracker.find(owed(`comment:${operation}`, 'x'), signal);
    expect(result).toEqual({ ok: true, value: 'absent' });
    const since = new Date(Date.parse('2026-11-20T10:00:00.000Z') - skewMilliseconds).toISOString();
    expect(sent[0]?.body).toMatchObject({ variables: { since, comment: recordId(operation) } });
    expect(JSON.stringify(sent[0]?.body)).not.toContain('edgar:op');
  });

  test("never counts another comment of the key user's as the write, even one carrying an old hidden marker", async () => {
    const found = answer(200, {
      data: {
        issue: {
          comments: {
            nodes: [{ id: 'c-1', body: `Done.\n\n${marker(operation)}`, user: { isMe: true } }],
          },
        },
      },
    });
    const { tracker } = trackerWith([found]);
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toEqual({
      ok: true,
      value: 'absent',
    });
  });

  test('says a comment is present when one has the derived record id, and answers with that id', async () => {
    const shape = await captured('comments');
    const node = CommentsAnswer.parse(shape.body).data.issue.comments.nodes[0];
    const nodes = [{ ...node, id: recordId(operation) }];
    const found = answer(shape.status, { data: { issue: { comments: { nodes } } } }, shape.headers);
    const { tracker } = trackerWith([found]);
    expect(await tracker.find(owed(`comment:${operation}`, 'x'), signal)).toEqual({
      ok: true,
      value: { comment: recordId(operation) },
    });
  });

  test('passes a failed read-back through', async () => {
    const { tracker } = trackerWith([await fixture('errors/limited')]);
    const result = await tracker.find(owed(`comment:${operation}`, 'x'), signal);
    expect(result).toMatchObject({ ok: false, error: { code: 'error_linear_rate_limited' } });
  });

  test('maps a read-back answer of the wrong shape to a bad answer', async () => {
    const { tracker } = trackerWith([answer(200, { data: { issue: null } })]);
    const result = await tracker.find(owed('status', 'Done'), signal);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_linear_bad_answer', operation: 'find.status' },
    });
  });

  test.each([
    ['done', 'present'],
    ['In Progress', 'absent'],
    [JSON.stringify({ state: 'Done', ahead: [] }), 'present'],
    [JSON.stringify({ state: 'In Testing', ahead: ['Done'] }), 'absent'],
  ] as const)('compares the status with %s: %s', async (name, expected) => {
    const { tracker } = trackerWith([
      answer(200, { data: { issue: { state: { name: 'Done' } } } }),
    ]);
    expect(await tracker.find(owed('status', name), signal)).toEqual({ ok: true, value: expected });
  });

  test.each([
    [{ id: 'u-ana', email: 'Ana@acme.dev' }, 'present'],
    [{ id: 'me-1', email: 'edgar@acme.dev' }, 'absent'],
  ] as const)(
    'reads back the assignee a status hands the card to, held by %j: %s',
    async (assignee, expected) => {
      const { tracker, sent } = trackerWith([
        answer(200, { data: { issue: { state: { name: 'Waiting' } } } }),
        answer(200, { data: { viewer: { id: 'me-1' }, issue: { assignee } } }),
      ]);
      const desired = JSON.stringify({
        state: 'Waiting',
        ahead: [],
        assignee: 'person:ana@acme.dev',
      });
      expect(await tracker.find(owed('status', desired), signal)).toEqual({
        ok: true,
        value: expected,
      });
      expect(sent).toHaveLength(2);
    },
  );

  test.each([
    ['["bug","edgar"]', 'present'],
    ['["edgar"]', 'absent'],
  ] as const)('compares the labels with %s: %s', async (desired, expected) => {
    const labels = answer(200, {
      data: { issue: { labels: { nodes: [{ name: 'edgar' }, { name: 'bug' }] } } },
    });
    const { tracker } = trackerWith([labels]);
    expect(await tracker.find(owed('labels', desired), signal)).toEqual({
      ok: true,
      value: expected,
    });
  });

  test('refuses to read back labels that are not a JSON array', async () => {
    const { tracker, sent } = trackerWith([]);
    expect(await tracker.find(owed('labels', '{}'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_linear_desired_invalid' },
    });
    expect(sent).toHaveLength(0);
  });

  test.each([
    [[{ id: 'r-9', emoji: 'eyes', user: { id: 'me' } }], 'present'],
    [[{ id: 'r-9', emoji: 'eyes', user: { id: 'someone' } }], 'absent'],
    [[{ id: recordId(operationId('row-1', 1)), emoji: 'eyes', user: null }], 'present'],
  ] as const)('finds the seen reaction in %j: %s', async (reactions, expected) => {
    const seen = answer(200, { data: { viewer: { id: 'me' }, issue: { reactions } } });
    const { tracker } = trackerWith([seen]);
    expect(await tracker.find(owed('reaction:seen', ''), signal)).toEqual({
      ok: true,
      value: expected,
    });
  });
});

describe('linearTracker.find of the assignee', () => {
  const me = { id: 'me-1', email: 'edgar@acme.dev' };
  const ana = { id: 'u-ana', email: 'Ana@acme.dev' };

  test.each([
    ['self', me, 'present'],
    ['self', ana, 'absent'],
    ['self', null, 'absent'],
    ['person:ana@acme.dev', ana, 'present'],
    ['person:ana@acme.dev', me, 'absent'],
    ['none', null, 'present'],
    ['none', ana, 'absent'],
  ] as const)('reads back %s against assignee %j: %s', async (desired, assignee, expected) => {
    const found = answer(200, { data: { viewer: { id: 'me-1' }, issue: { assignee } } });
    const { tracker, sent } = trackerWith([found]);
    expect(await tracker.find(owed('assignee', desired), signal)).toEqual({
      ok: true,
      value: expected,
    });
    expect(sent[0]?.body).toMatchObject({
      variables: { id: '5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01' },
    });
  });
});
