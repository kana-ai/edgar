import { describe, expect, test } from 'bun:test';
import { err, feedPosition, ok, type ProviderError } from '@edgar/core';
import { z } from 'zod';
import type { Answer } from '../../src/client/rest';
import type { Session } from '../../src/client/token';
import { entityLimit, overlapMilliseconds, pageSize, vantaFeeder } from '../../src/feeder/poll';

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

/**
 * Polls once with the given answers.
 * @param answers The bodies or failures, in order.
 * @param position The saved position.
 * @returns The result and the paths and queries sent.
 */
async function poll(answers: readonly unknown[], position: unknown = null) {
  const queries: string[] = [];
  const queue = [...answers];
  const reader: Session = {
    get: async (_call, path, query) => {
      queries.push(`${path}?${query.toString()}`);
      const next = queue.shift();
      if (isFailure(next)) return err(next);
      const answer: Answer = { json: next, headers: new Headers(), bytes: 0 };
      return ok(answer);
    },
  };
  const saved = position === null ? null : feedPosition.parse(JSON.stringify(position));
  const result = await vantaFeeder({ session: reader, now: () => now }).poll(saved, signal);
  return { result, queries };
}

const Position = z.object({
  since: z.string().nullable(),
  started: z.string().nullable(),
  cursor: z.string().nullable(),
});

const since = '2026-11-28T08:00:00.000Z';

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
      author: { id: 'vanta' },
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

  test('fences the remediation text and the failing resources as data in a later sweep', async () => {
    const { result, queries } = await poll([page([vantaTest()]), entities], {
      since,
      started: null,
      cursor: null,
    });
    expect(queries[1]).toBe(
      '/v1/tests/aws-account-access-removed-on-termination/entities?entityStatus=FAILING&pageSize=20',
    );
    if (!result.ok) throw new Error(result.error.code);
    const body = result.value.items[0]?.body ?? '';
    expect(body.match(/<<<data-/g)).toHaveLength(4);
    expect(body).toContain('Remove all accounts listed from AWS.');
    expect(body).toContain('- account-123456789012 (AWS account)');
    expect(body).toContain(
      'Status NEEDS_ATTENTION, remediation OVERDUE, remediate by 2026-12-01T00:00:00.000Z.',
    );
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
    expect(queries).toHaveLength(entityLimit + 1);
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

  test('refuses a position it did not write without calling Vanta', async () => {
    const { result, queries } = await poll([], { since: 'yesterday', started: null, cursor: null });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_position_invalid', progress: 'not_sent' },
    });
    expect(queries).toHaveLength(0);
  });
});
