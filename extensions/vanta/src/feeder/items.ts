import { err, ok, type FeedItem, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import {
  Entity,
  internal,
  openItems,
  stateOf,
  Test,
  testItem,
  type Failing,
  type Resource,
} from './item';
import { internalMerges } from './merges';
import { placesOf, type Places } from './places';
import type { VantaFeedContext } from './poll';

/** The most tests whose failing resources one poll reads, to stay within Vanta's rate limit. */
export const entityLimit = 10;

const entityPageSize = 100;

/** The failing resources read of a test whose internal pull requests are deactivated, since each may cost a GitHub search and GitHub allows 30 a minute. */
const pullPageSize = 20;

const Entities = z.object({
  results: z.object({
    data: z.array(Entity).max(entityPageSize),
    pageInfo: z.object({ hasNextPage: z.boolean() }),
  }),
});

/** A test that becomes an item, and the state of that item. */
export interface Changed {
  readonly test: Test;
  readonly state: FeedItem['state'];
}

/**
 * Reads one page of the resources failing a test.
 * @param context The session and the listed tests.
 * @param test The test.
 * @param signal Cancels the call.
 * @returns The failing resources, or the classified failure.
 */
async function failingOf(
  context: VantaFeedContext,
  test: Test,
  signal: AbortSignal,
): Promise<Result<Failing, ProviderError>> {
  const call: Call = { operation: 'tests.entities', target: test.id };
  const listed = context.internalPulls?.tests.includes(test.id) === true;
  const query = new URLSearchParams({
    entityStatus: 'FAILING',
    pageSize: String(listed ? pullPageSize : entityPageSize),
  });
  const path = `/v1/tests/${encodeURIComponent(test.id)}/entities`;
  const answer = await context.session.get(call, path, query, signal);
  if (!answer.ok) return answer;
  const parsed = Entities.safeParse(answer.value.json);
  if (!parsed.success) return err(badAnswer(call, parsed.error.issues));
  return ok({ entities: parsed.data.results.data, more: parsed.data.results.pageInfo.hasNextPage });
}

/**
 * Leaves the resources of internal repositories out of what a test fails on.
 * @param failing The resources read.
 * @param repositories The internal repositories.
 * @returns The other resources, or undefined when every resource read was internal, so the test is not raised.
 */
function outsideOf(failing: Failing, repositories: readonly string[]): Failing | undefined {
  const entities = failing.entities.filter((entity) => !internal(entity, repositories));
  const onlyInternal = entities.length === 0 && failing.entities.length > 0 && !failing.more;
  return onlyInternal ? undefined : { entities, more: failing.more };
}

/**
 * Deactivates in Vanta, with the mount's reason, the pull requests a listed test fails on that were merged in an internal repository without an approval, and leaves them out of the test; a GitHub failure for now is returned so the poll asks again, one for good is logged and the test stays as read.
 * @param context The session, the GitHub reader, the internal repositories, the listed tests and the log.
 * @param test The test.
 * @param failing The resources read.
 * @param signal Cancels the calls.
 * @returns The other resources, undefined when none is left and no more were to read, or the temporary failure.
 */
async function settledOf(
  context: VantaFeedContext,
  test: Test,
  failing: Failing,
  signal: AbortSignal,
): Promise<Result<Failing | undefined, ProviderError>> {
  const { internalPulls: pulls, github } = context;
  if (pulls === undefined || github === undefined || context.upstream !== true) return ok(failing);
  if (!pulls.tests.includes(test.id)) return ok(failing);
  const found = await internalMerges(
    github,
    context.internalRepositories ?? [],
    failing.entities,
    signal,
  );
  if (!found.ok && found.error.retry === 'temporary') return found;
  if (!found.ok)
    context.log?.warn('vanta: GitHub could not say which pull requests are internal', {
      test: test.id,
      code: found.error.code,
    });
  const internal = found.ok ? found.value : new Set<string>();
  const call: Call = { operation: 'tests.deactivate', target: test.id };
  const kept: Resource[] = [];
  for (const entity of failing.entities) {
    if (!internal.has(entity.id)) {
      kept.push(entity);
      continue;
    }
    const path = `/v1/tests/${encodeURIComponent(test.id)}/entities/${encodeURIComponent(entity.id)}/deactivate`;
    const sent = await context.session.post(call, path, { deactivateReason: pulls.reason }, signal);
    if (!sent.ok && sent.error.retry === 'temporary') return sent;
    if (!sent.ok && sent.error.code !== 'error_vanta_not_found') kept.push(entity);
  }
  const none = kept.length === 0 && failing.entities.length > 0 && !failing.more;
  return ok(none ? undefined : { entities: kept, more: failing.more });
}

/**
 * Reads where failing resources are; a failure for now is returned so the poll asks again, one for good is logged and the resources keep no place, so they route by their names.
 * @param context The session and the log.
 * @param signal Cancels the calls.
 * @returns The places, or the temporary failure.
 */
async function knownPlaces(
  context: VantaFeedContext,
  signal: AbortSignal,
): Promise<Result<Places, ProviderError>> {
  const places = await placesOf(context, signal);
  if (places.ok || places.error.retry === 'temporary') return places;
  context.log?.warn('vanta: could not read which assets its vulnerabilities are in', {
    code: places.error.code,
  });
  return ok(new Map());
}

/**
 * Reads the resources failing a test that its items hold: those of internal repositories and the internal merges it deactivated are left out, and each has its place when Vanta says where it is.
 * @param context The session.
 * @param test The test.
 * @param places Reads the places, once for every test of a poll.
 * @param signal Cancels the calls.
 * @returns The resources, undefined when none is left and no more were to read, or the classified failure.
 */
async function heldOf(
  context: VantaFeedContext,
  test: Test,
  places: () => Promise<Result<Places, ProviderError>>,
  signal: AbortSignal,
): Promise<Result<Failing | undefined, ProviderError>> {
  const read = await failingOf(context, test, signal);
  if (!read.ok) return read;
  const settled = await settledOf(context, test, read.value, signal);
  if (!settled.ok || settled.value === undefined) return settled;
  const repositories = context.internalRepositories ?? [];
  const named = outsideOf(settled.value, repositories);
  if (named === undefined || named.entities.length === 0) return ok(named);
  const known = await places();
  if (!known.ok) return known;
  const entities = named.entities.map((entity) => ({
    ...entity,
    place: known.value.get(entity.id),
  }));
  return ok(outsideOf({ entities, more: named.more }, repositories));
}

/** The items of one poll page, and the ids of the items of split tests that are still open. */
export interface Made {
  readonly items: readonly FeedItem[];
  readonly split: readonly string[];
}

/**
 * Builds the items of one test that changed: its open items, and the archived ones of the projects it no longer fails in, unless more resources were to read; a test that passes archives its own item and each project's.
 * @param test The test and its item state.
 * @param failing The resources failing it, when they were read.
 * @param split The ids of the open items of split tests.
 * @param placement How resources route.
 * @returns The test's items, and the ids of split tests that stay open.
 */
function madeOf(
  { test, state }: Changed,
  failing: Failing | undefined,
  split: readonly string[],
  placement: NonNullable<VantaFeedContext['placement']>,
): Made {
  const prefix = `${test.id}:`;
  const open =
    state === 'open' && failing !== undefined
      ? openItems(test, failing, placement)
      : [testItem(test, { state, failing, placement })];
  const made = open.map((item) => String(item.upstreamId)).filter((id) => id.startsWith(prefix));
  const whole = state !== 'open' || (failing !== undefined && !failing.more);
  const gone = split.filter((id) => whole && id.startsWith(prefix) && !made.includes(id));
  const closed = gone.map((id) =>
    testItem(test, {
      state: 'closed',
      failing: undefined,
      placement,
      project: id.slice(prefix.length),
    }),
  );
  const kept = split.filter((id) => !gone.includes(id) && !made.includes(id));
  return { items: [...open, ...closed], split: [...kept, ...made] };
}

/**
 * Builds the items of the tests that changed, reading the failing resources of newly failing tests up to the bound, and where they are once; the first sweep reads none, since its items are history; a test that fails only on internal repositories, or only on internal merges it deactivated, is not raised.
 * @param context The session.
 * @param tests The tests that changed.
 * @param sweep Whether this is the first sweep, and the ids of the open items of split tests.
 * @param signal Cancels the calls.
 * @returns The items and the ids of split tests that stay open, or the classified failure.
 */
export async function itemsOf(
  context: VantaFeedContext,
  tests: readonly Changed[],
  sweep: { readonly history: boolean; readonly split: readonly string[] },
  signal: AbortSignal,
): Promise<Result<Made, ProviderError>> {
  const items: FeedItem[] = [];
  const placement = context.placement ?? { places: {} };
  let { split } = sweep;
  let reads = 0;
  let known: ReturnType<typeof knownPlaces> | undefined;
  const places = () => (known ??= knownPlaces(context, signal));
  for (const changed of tests) {
    let failing: Failing | undefined;
    if (changed.state === 'open' && !sweep.history && reads < entityLimit) {
      reads += 1;
      const held = await heldOf(context, changed.test, places, signal);
      if (!held.ok) return held;
      if (held.value === undefined) continue;
      failing = held.value;
    }
    const made = madeOf(changed, failing, split, placement);
    items.push(...made.items);
    split = made.split;
  }
  return ok({ items, split });
}

/** A test's page in Vanta's console, or a test's id, with the project of one part of it after a colon. */
const reference =
  /^(?:https:\/\/app\.vanta\.com\/(?:c\/[^/]+\/)?tests\/)?([\w-]{1,200})(?::(.{1,80}))?$/;

/**
 * Reads the item of one failing test, as a person names it: by the test's id or link, or by the id of one project's part, <test>:<project>.
 * shortcut: the poll's position does not hold an item read here, so a project's part of a test is archived when the test passes only once a poll raised it too; keep the set in mount state when a card read by hand must close by itself.
 * @param context The session.
 * @param named What the person named.
 * @param signal Cancels the calls.
 * @returns The item; undefined when Vanta has no such test, it does not fail, or it fails in several projects and none was named; or the classified failure.
 */
export async function readItem(
  context: VantaFeedContext,
  named: string,
  signal: AbortSignal,
): Promise<Result<FeedItem | undefined, ProviderError>> {
  const [, id, project] = reference.exec(named.trim()) ?? [];
  if (id === undefined) return ok(undefined);
  const call: Call = { operation: 'tests.get', target: id };
  const answer = await context.session.get(call, `/v1/tests/${id}`, new URLSearchParams(), signal);
  if (!answer.ok) return answer.error.code === 'error_vanta_not_found' ? ok(undefined) : answer;
  const test = Test.safeParse(answer.value.json);
  if (!test.success) return err(badAnswer(call, test.error.issues));
  if (stateOf(test.data) !== 'open') return ok(undefined);
  const changed: Changed = { test: test.data, state: 'open' };
  const made = await itemsOf(context, [changed], { history: false, split: [] }, signal);
  if (!made.ok) return made;
  const { items } = made.value;
  const wanted = project === undefined ? undefined : `${id}:${project.toLowerCase()}`;
  if (wanted === undefined) return ok(items.length === 1 ? items[0] : undefined);
  return ok(items.find((item) => item.upstreamId === wanted));
}
