import { err, ok, type FeedItem, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from '../client/mapping';
import type { LiveCheck } from '../site/check';
import { Entity, internal, stateOf, Test, type Failing, type Resource } from './item';
import { internalMerges } from './merges';
import { placeLookup, placesOf, type PlaceLookup, type Places } from './places';
import type { VantaFeedContext } from './poll';
import { fits, madeRead, madeUnread, passed, type Changed, type Made, type Sweep } from './raised';

/** The most tests whose failing resources one poll reads, to stay within Vanta's rate limit. */
export const entityLimit = 10;

const entityPageSize = 100;

/** The most websites one poll checks live, so the checks stay well within the poll's timeout. */
export const siteLimit = 2;

/** What Vanta calls a failing resource that is a website. */
const website = 'URL';

/** The failing resources read of a test whose internal pull requests are deactivated, since each may cost a GitHub search and GitHub allows 30 a minute. */
const pullPageSize = 20;

const Entities = z.object({
  results: z.object({
    data: z.array(Entity).max(entityPageSize),
    pageInfo: z.object({ hasNextPage: z.boolean() }),
  }),
});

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
 * Reads the resources failing a test that its items hold: those of internal repositories and the internal merges it deactivated are left out, and each has its place when Vanta says where it is, from its lists or, past their bound, read by id.
 * @param context The session.
 * @param test The test.
 * @param places Reads the places: the lists once for every test of a poll, then by id what they left out.
 * @param signal Cancels the calls.
 * @returns The resources, undefined when none is left and no more were to read, or the classified failure.
 */
async function heldOf(
  context: VantaFeedContext,
  test: Test,
  places: {
    readonly listed: () => Promise<Result<Places, ProviderError>>;
    readonly lookup: PlaceLookup;
  },
  signal: AbortSignal,
): Promise<Result<Failing | undefined, ProviderError>> {
  const read = await failingOf(context, test, signal);
  if (!read.ok) return read;
  const settled = await settledOf(context, test, read.value, signal);
  if (!settled.ok || settled.value === undefined) return settled;
  const repositories = context.internalRepositories ?? [];
  const named = outsideOf(settled.value, repositories);
  if (named === undefined || named.entities.length === 0) return ok(named);
  const known = await places.listed();
  if (!known.ok) return known;
  const missing = named.entities.flatMap((entity) =>
    known.value.has(entity.id) ? [] : [entity.id],
  );
  const looked = await places.lookup(missing, signal);
  if (!looked.ok) return looked;
  const entities = named.entities.map((entity) => ({
    ...entity,
    place: known.value.get(entity.id) ?? looked.value.get(entity.id),
  }));
  return ok(outsideOf({ entities, more: named.more }, repositories));
}

/**
 * Orders the tests of a page: the ones that flipped, then the ones that keep failing, the one read longest ago first; one the position does not know and has no room for is left out, since it would be raised at every sweep.
 * @param tests The tests.
 * @param sweep The items remembered, the one read longest ago first.
 * @returns The tests in order.
 */
function ordered(tests: readonly Changed[], { raised }: Sweep): readonly Changed[] {
  const ids = [...raised.keys()];
  const read = ({ test }: Changed) =>
    ids.findIndex((id) => id === test.id || id.startsWith(`${test.id}:`));
  const turn = (changed: Changed) => (changed.flipped ? -2 : read(changed));
  return tests
    .filter((each) => each.flipped || read(each) >= 0 || fits(raised, each.test.id))
    .toSorted((one, other) => turn(one) - turn(other));
}

/**
 * Says what a failed read of a test's resources means: a failure for now fails the poll, so it asks again, and so does one of a test that flipped; a test that keeps failing is left for a later sweep when Vanta refuses for good.
 * @param context The log.
 * @param changed The test.
 * @param failure The classified failure.
 * @returns True when the test is left out.
 */
function leftOut(
  { log }: VantaFeedContext,
  { test, flipped }: Changed,
  failure: ProviderError,
): boolean {
  if (flipped || failure.retry === 'temporary') return false;
  log?.warn('vanta: could not read what fails a test', { test: test.id, code: failure.code });
  return true;
}

/**
 * Builds the items of a test whose resources were read; when one of them opens and a failing resource is a website, checks each such website live, once a poll and up to the bound, and builds them again with what it found.
 * @param context The checker of websites.
 * @param changed The test.
 * @param failing The resources read.
 * @param sweep What the items are made with.
 * @param checked The checks of this poll, by name.
 * @param signal Cancels the checks.
 * @returns The items and what is remembered then.
 */
async function madeChecked(
  context: VantaFeedContext,
  changed: Changed,
  failing: Failing,
  sweep: Sweep,
  checked: Map<string, Promise<LiveCheck | undefined>>,
  signal: AbortSignal,
): Promise<Made> {
  const made = madeRead(changed, failing, sweep);
  const { site } = context;
  const opens = made.items.some((item) => item.state === 'open');
  const sites = failing.entities.some((entity) => entity.responseType === website);
  if (site === undefined || !opens || !sites) return made;
  const entities: Resource[] = [];
  for (const entity of failing.entities) {
    const name = entity.displayName.trim().toLowerCase();
    const known = checked.get(name);
    if (entity.responseType !== website || (known === undefined && checked.size >= siteLimit)) {
      entities.push(entity);
      continue;
    }
    const live = known ?? site(name, signal);
    checked.set(name, live);
    entities.push({ ...entity, live: await live });
  }
  return madeRead(changed, { ...failing, entities }, sweep);
}

/**
 * Builds the items of a page's tests: those that flipped, and those that keep failing whose resources changed. It reads the failing resources up to the bound, and where they are once; the first sweep reads none, since its items are history; a failing website of an item that opens is checked live; a test that fails only on internal repositories, or only on internal merges it deactivated, is not raised.
 * @param context The session.
 * @param tests The tests that flipped or keep failing.
 * @param sweep What the items are made with.
 * @param signal Cancels the calls.
 * @returns The items and the open items to remember, or the classified failure.
 */
export async function itemsOf(
  context: VantaFeedContext,
  tests: readonly Changed[],
  sweep: Sweep,
  signal: AbortSignal,
): Promise<Result<Made, ProviderError>> {
  const items: FeedItem[] = [];
  let { raised } = sweep;
  let reads = 0;
  let known: ReturnType<typeof knownPlaces> | undefined;
  const checked = new Map<string, Promise<LiveCheck | undefined>>();
  const places = {
    listed: () => (known ??= knownPlaces(context, signal)),
    lookup: placeLookup(context),
  };
  for (const changed of ordered(tests, sweep)) {
    const read = changed.state === 'open' && !sweep.history && reads < entityLimit;
    if (!read && !changed.flipped) continue;
    if (!read) {
      const made = madeUnread(changed, { ...sweep, raised });
      items.push(...made.items);
      raised = made.raised;
      continue;
    }
    reads += 1;
    const held = await heldOf(context, changed.test, places, signal);
    if (!held.ok && !leftOut(context, changed, held.error)) return held;
    if (!held.ok || held.value === undefined) {
      if (!changed.flipped) raised = passed(changed.test, raised);
      continue;
    }
    const made = await madeChecked(
      context,
      changed,
      held.value,
      { ...sweep, raised },
      checked,
      signal,
    );
    items.push(...made.items);
    raised = made.raised;
  }
  return ok({ items, raised });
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
  const changed: Changed = { test: test.data, state: 'open', flipped: true };
  const sweep: Sweep = {
    history: false,
    raised: new Map(),
    placement: context.placement ?? { places: {} },
    at: new Date(context.now()).toISOString(),
  };
  const made = await itemsOf(context, [changed], sweep, signal);
  if (!made.ok) return made;
  const { items } = made.value;
  const wanted = project === undefined ? undefined : `${id}:${project.toLowerCase()}`;
  if (wanted === undefined) return ok(items.length === 1 ? items[0] : undefined);
  return ok(items.find((item) => item.upstreamId === wanted));
}
