import { err, ok, problem, type ProviderError, type Result, type Silence } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, notSent, type Call } from '../client/mapping';
import { errors } from '../error';
import { Entity, projectIn } from './item';
import { placesOf } from './places';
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
 * @param test The test.
 * @param decidedAt When the person decided.
 * @param signal Cancels the calls.
 * @returns The resource ids, or the classified failure.
 */
async function failingBefore(
  context: VantaFeedContext,
  test: string,
  decidedAt: string,
  signal: AbortSignal,
): Promise<Result<readonly string[], ProviderError>> {
  const call: Call = { operation: 'tests.entities', target: test };
  const path = `/v1/tests/${encodeURIComponent(test)}/entities`;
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
        Date.parse(entity.createdDate) <= Date.parse(decidedAt),
    );
    ids.push(...before.map((entity) => entity.id));
    if (!pageInfo.hasNextPage || pageInfo.endCursor === null) return ok(ids);
    cursor = pageInfo.endCursor;
  }
  const limit = deactivatePages * resourcePageSize;
  const found = problem(errors, 'error_vanta_test_too_large', { test, limit });
  return err(notSent(found, call));
}

/**
 * Keeps the resources a project's part of a test holds: those in an asset of that project, as places say now; a resource with no place is in no one's part.
 * @param context The session and how resources route.
 * @param ids The failing resources.
 * @param project The project.
 * @param signal Cancels the calls.
 * @returns The resource ids, or the classified failure.
 */
async function ownOf(
  context: VantaFeedContext,
  ids: readonly string[],
  project: string,
  signal: AbortSignal,
): Promise<Result<readonly string[], ProviderError>> {
  const places = await placesOf(context, signal);
  if (!places.ok) return places;
  const placement = context.placement ?? { places: {} };
  return ok(ids.filter((id) => projectIn({ place: places.value.get(id) }, placement) === project));
}

/**
 * Deactivates, on a person's word, the resources failing the test a work item names, or only those of the project whose part of the test it is, with their words as the reason; a resource Vanta first saw fail after they decided was not part of it and is left as it is.
 * @param context The session.
 * @param silence The item, the words and when the person decided.
 * @param signal Cancels the calls.
 * @returns Nothing once every resource is deactivated, or the first classified failure.
 */
export async function deactivateFailing(
  context: VantaFeedContext,
  silence: Silence,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const id = String(silence.upstreamId);
  const colon = id.indexOf(':');
  const test = colon === -1 ? id : id.slice(0, colon);
  const failing = await failingBefore(context, test, silence.decidedAt, signal);
  if (!failing.ok) return failing;
  const own =
    colon === -1 ? failing : await ownOf(context, failing.value, id.slice(colon + 1), signal);
  if (!own.ok) return own;
  const call: Call = { operation: 'tests.deactivate', target: silence.upstreamId };
  for (const entity of own.value) {
    const path = `/v1/tests/${encodeURIComponent(test)}/entities/${encodeURIComponent(entity)}/deactivate`;
    const sent = await context.session.post(call, path, { deactivateReason: silence.note }, signal);
    if (!sent.ok) return sent;
  }
  return ok(undefined);
}
