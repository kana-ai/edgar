import { err, ok, problem, type ProviderError, type Result, type Silence } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent, type Call } from '../client/mapping';
import { errors } from '../error';
import { Entity } from './item';
import type { VantaFeedContext } from './poll';

/** The most pages of failing resources one answer reads before it deactivates them. */
export const deactivatePages = 10;

const resourcePageSize = 100;

const Listed = z.object({
  results: z.object({
    data: z
      .array(Entity.extend({ entityStatus: z.string().max(40), createdDate: z.iso.datetime() }))
      .max(resourcePageSize),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(1000).nullable() }),
  }),
});

/**
 * Reads the resources failing a test that Vanta first saw fail before the person decided, every page of them, so none is written before all are known.
 * @param context The session.
 * @param silence The test and when the person decided.
 * @param signal Cancels the calls.
 * @returns The resource ids, or the classified failure.
 */
async function failingBefore(
  context: VantaFeedContext,
  silence: Silence,
  signal: AbortSignal,
): Promise<Result<readonly string[], ProviderError>> {
  const call: Call = { operation: 'tests.entities', target: silence.upstreamId };
  const path = `/v1/tests/${encodeURIComponent(silence.upstreamId)}/entities`;
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let read = 0; read < deactivatePages; read += 1) {
    const query = new URLSearchParams({
      entityStatus: 'FAILING',
      pageSize: String(resourcePageSize),
    });
    if (cursor !== null) query.set('pageCursor', cursor);
    const answer = await context.session.get(call, path, query, signal);
    if (!answer.ok) return answer;
    const listed = Listed.safeParse(answer.value.json);
    if (!listed.success) return err(badAnswer(call, listed.error.issues));
    const { data, pageInfo } = listed.data.results;
    const before = data.filter(
      (entity) =>
        entity.entityStatus === 'FAILING' &&
        Date.parse(entity.createdDate) <= Date.parse(silence.decidedAt),
    );
    ids.push(...before.map((entity) => entity.id));
    if (!pageInfo.hasNextPage || pageInfo.endCursor === null) return ok(ids);
    cursor = pageInfo.endCursor;
  }
  const limit = deactivatePages * resourcePageSize;
  const found = problem(errors, 'error_vanta_test_too_large', { test: silence.upstreamId, limit });
  return err(notSent(found, call));
}

/**
 * Deactivates, on a person's word, the resources failing the test a work item names, with their words as the reason; a resource Vanta first saw fail after they decided was not part of it and is left as it is.
 * @param context The session.
 * @param silence The test, the words and when the person decided.
 * @param signal Cancels the calls.
 * @returns Nothing once every resource is deactivated, or the first classified failure.
 */
export async function deactivateFailing(
  context: VantaFeedContext,
  silence: Silence,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const ids = await failingBefore(context, silence, signal);
  if (!ids.ok) return ids;
  const test = encodeURIComponent(silence.upstreamId);
  const call: Call = { operation: 'tests.deactivate', target: silence.upstreamId };
  for (const id of ids.value) {
    const path = `/v1/tests/${test}/entities/${encodeURIComponent(id)}/deactivate`;
    const sent = await context.session.post(call, path, { deactivateReason: silence.note }, signal);
    if (!sent.ok) return sent;
  }
  return ok(undefined);
}
