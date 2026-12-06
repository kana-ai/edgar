import { describe, expect, test } from 'bun:test';
import { err, ok, upstreamId, type ProviderError, type Result, type Silence } from '@edgar/core';
import { refusedWrite } from '../../src/client/mapping';
import type { Answer } from '../../src/client/rest';
import type { Session } from '../../src/client/token';
import { vantaFeeder } from '../../src/feeder/poll';
import { deactivateFailing, deactivatePages } from '../../src/feeder/silence';

const signal = new AbortController().signal;

const testId = 'github-repo-access-reviewed';

const decided: Silence = {
  upstreamId: upstreamId.parse(testId),
  note: 'These two repositories are archived and read only, so access to them is accepted.',
  reason: 'accepted',
  decidedAt: '2026-11-20T10:00:00.000Z',
};

/**
 * Builds one failing resource as Vanta's documented entities answer shows it, with a made-up name.
 * @param id Its id.
 * @param created When Vanta first saw it fail.
 * @returns The resource as Vanta sends it.
 */
function entity(id: string, created = '2026-11-19T08:00:00.000Z') {
  return {
    id,
    entityStatus: 'FAILING',
    displayName: `acme/${id}`,
    responseType: 'Repository',
    deactivatedReason: null,
    lastUpdatedDate: '2026-11-21T08:00:00.000Z',
    createdDate: created,
  };
}

/**
 * Wraps resources in Vanta's documented page shape.
 * @param data The resources.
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
        startCursor: null,
      },
      data,
    },
  };
}

/**
 * Builds a session that answers reads with the given pages and writes with the given results, and records both.
 * @param pages The read answers, in order.
 * @param writes The write results, in order; a write with none left is accepted.
 * @returns The session and what it was asked.
 */
function sessionOf(pages: readonly unknown[], writes: readonly Result<void, ProviderError>[] = []) {
  const reads: string[] = [];
  const posts: { readonly path: string; readonly body: unknown }[] = [];
  const pageQueue = [...pages];
  const writeQueue = [...writes];
  const answer = (json: unknown): Answer => ({ json, headers: new Headers(), bytes: 0 });
  const session: Session = {
    get: async (_call, path, query) => {
      reads.push(`${path}?${query.toString()}`);
      return ok(answer(pageQueue.shift()));
    },
    post: async (_call, path, body) => {
      posts.push({ path, body });
      const next = writeQueue.shift() ?? ok(undefined);
      return next.ok ? ok(answer(undefined)) : next;
    },
  };
  return { context: { session, now: Date.now }, reads, posts };
}

describe('deactivateFailing', () => {
  test('deactivates each resource failing since before the person decided, page by page, with their words as the reason', async () => {
    const { context, reads, posts } = sessionOf([
      page([entity('repo-1')], 'cursor-1'),
      page([entity('repo-2', '2026-11-20T10:05:00.000Z'), entity('repo-3')]),
    ]);
    expect(await deactivateFailing(context, decided, signal)).toEqual(ok(undefined));
    expect(reads).toEqual([
      `/v1/tests/${testId}/entities?entityStatus=FAILING&pageSize=100`,
      `/v1/tests/${testId}/entities?entityStatus=FAILING&pageSize=100&pageCursor=cursor-1`,
    ]);
    expect(posts).toEqual([
      {
        path: `/v1/tests/${testId}/entities/repo-1/deactivate`,
        body: { deactivateReason: decided.note },
      },
      {
        path: `/v1/tests/${testId}/entities/repo-3/deactivate`,
        body: { deactivateReason: decided.note },
      },
    ]);
  });

  test('leaves a test with no failing resource as it is', async () => {
    const { context, posts } = sessionOf([page([])]);
    expect(await deactivateFailing(context, decided, signal)).toEqual(ok(undefined));
    expect(posts).toEqual([]);
  });

  test('stops at the first write Vanta refuses and returns its failure', async () => {
    const refused = refusedWrite({ operation: 'tests.deactivate', target: testId }, 'refused');
    const { context, posts } = sessionOf(
      [page([entity('repo-1'), entity('repo-3')])],
      [err(refused)],
    );
    expect(await deactivateFailing(context, decided, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_write_refused', retry: 'permanent' },
    });
    expect(posts).toHaveLength(1);
  });

  test('refuses a test failing on more resources than it reads, before it writes any', async () => {
    const pages = Array.from({ length: deactivatePages }, (_, at) =>
      page([entity(`repo-${at}`)], `cursor-${at}`),
    );
    const { context, posts } = sessionOf(pages);
    expect(await deactivateFailing(context, decided, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_test_too_large', retry: 'permanent', progress: 'not_sent' },
    });
    expect(posts).toEqual([]);
  });

  test('maps a page of the wrong shape to a bad answer', async () => {
    const { context } = sessionOf([{ results: { data: [{ id: 'repo-1' }] } }]);
    expect(await deactivateFailing(context, decided, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_bad_answer' },
    });
  });

  test('is offered only by a mount that sets upstream', () => {
    const { context } = sessionOf([]);
    expect(vantaFeeder(context).silence).toBeUndefined();
    expect(vantaFeeder({ ...context, upstream: true }).silence).toBeFunction();
  });

  test('takes no close Edgar decides itself, so only a person deactivates a resource', () => {
    const { context } = sessionOf([]);
    expect(vantaFeeder(context).closesOnProof).toBeUndefined();
    expect(vantaFeeder({ ...context, upstream: true }).closesOnProof).toBeUndefined();
  });
});
