import {
  err,
  feedPosition,
  ok,
  savedPosition,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type Logger,
  type Placement,
  type PollPage,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import type { GithubReader } from '../client/github';
import { badAnswer, type Call } from '../client/mapping';
import type { Session } from '../client/token';
import { changedAt, Entity, internal, stateOf, Test, testItem, type Failing } from './item';
import { internalMerges } from './merges';
import { deactivateFailing } from './silence';

/** The tests whose failing pull requests merged in an internal repository without an approval are deactivated in Vanta, never filed, and the reason Vanta records. */
interface InternalPulls {
  readonly tests: readonly string[];
  readonly reason: string;
}

/** What the Vanta feeder is built from: its session, the clock and, when the mount sets them, how resources route, which repositories are internal, whether a person's word closes findings in Vanta, which tests deactivate internal merges, the GitHub reader that finds them and the mount's log. */
export interface VantaFeedContext {
  readonly session: Session;
  readonly now: () => number;
  readonly placement?: Placement;
  readonly internalRepositories?: readonly string[];
  readonly upstream?: boolean;
  readonly internalPulls?: InternalPulls;
  readonly github?: GithubReader;
  readonly log?: Logger;
}

/** The tests asked for in one page. */
export const pageSize = 100;

/** The most tests whose failing resources one poll reads, to stay within Vanta's rate limit. */
export const entityLimit = 10;

/** How far back each sweep looks before the last one began, so a flip saved while it ran is not missed. */
export const overlapMilliseconds = 300_000;

const entityPageSize = 20;

const Position = z.strictObject({
  since: z.iso.datetime().nullable(),
  started: z.iso.datetime().nullable(),
  cursor: z.string().min(1).max(1000).nullable(),
});

type Position = z.output<typeof Position>;

const PageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(1000).nullable() });

const Page = z.object({
  results: z.object({ data: z.array(z.unknown()).max(pageSize), pageInfo: PageInfo }),
});

const Entities = z.object({
  results: z.object({ data: z.array(Entity).max(entityPageSize), pageInfo: PageInfo }),
});

const listCall: Call = { operation: 'tests.list', target: undefined };

/** A test that becomes an item, and the state of that item. */
interface Changed {
  readonly test: Test;
  readonly state: FeedItem['state'];
}

/**
 * Tells whether a test becomes an item in this sweep: the first sweep takes every failing test as history, later sweeps take every test that flipped since the last one began.
 * @param test The test.
 * @param since When the last sweep began, less the overlap; null in the first sweep.
 * @returns The test and its item state, or nothing when it does not become an item.
 */
function changedOf(test: Test, since: string | null): readonly Changed[] {
  const state = stateOf(test);
  if (state === undefined) return [];
  if (since === null) return state === 'open' ? [{ test, state }] : [];
  return Date.parse(changedAt(test)) >= Date.parse(since) ? [{ test, state }] : [];
}

/**
 * Reads one page of the resources failing a test.
 * @param context The session.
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
  const query = new URLSearchParams({ entityStatus: 'FAILING', pageSize: String(entityPageSize) });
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
  const kept: Entity[] = [];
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
 * Builds the items of the tests that changed, reading the failing resources of newly failing tests up to the bound; the first sweep reads none, since its items are history; a test that fails only on internal repositories, or only on internal merges it deactivated, is not raised.
 * @param context The session.
 * @param tests The tests that changed.
 * @param history Whether this is the first sweep.
 * @param signal Cancels the calls.
 * @returns The items, or the classified failure.
 */
async function itemsOf(
  context: VantaFeedContext,
  tests: readonly Changed[],
  history: boolean,
  signal: AbortSignal,
): Promise<Result<readonly FeedItem[], ProviderError>> {
  const items: FeedItem[] = [];
  const placement = context.placement ?? { places: {} };
  let reads = 0;
  for (const { test, state } of tests) {
    let failing: Failing | undefined;
    if (state === 'open' && !history && reads < entityLimit) {
      reads += 1;
      const read = await failingOf(context, test, signal);
      if (!read.ok) return read;
      const settled = await settledOf(context, test, read.value, signal);
      if (!settled.ok) return settled;
      if (settled.value === undefined) continue;
      failing = outsideOf(settled.value, context.internalRepositories ?? []);
      if (failing === undefined) continue;
    }
    items.push(testItem(test, state, failing, placement));
  }
  return ok(items);
}

/**
 * Reads one page of tests in the current sweep and makes items of the tests that flipped: failing tests open, passing tests archive.
 * @param context The session and the clock.
 * @param position Where the sweep stands.
 * @param signal Cancels the calls.
 * @returns The page, complete when the sweep ends, or the classified failure.
 */
async function pollPage(
  context: VantaFeedContext,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const at = savedPosition(Position, position, { since: null, started: null, cursor: null });
  const { since, cursor } = at;
  const started = at.started ?? new Date(context.now()).toISOString();
  const query = new URLSearchParams({
    pageSize: String(pageSize),
    ...(cursor === null ? {} : { pageCursor: cursor }),
  });
  const answer = await context.session.get(listCall, '/v1/tests', query, signal);
  if (!answer.ok) return answer;
  const page = Page.safeParse(answer.value.json);
  if (!page.success) return err(badAnswer(listCall, page.error.issues));
  const tests = page.data.results.data.flatMap((test) => {
    const parsed = Test.safeParse(test);
    return parsed.success ? changedOf(parsed.data, since) : [];
  });
  const items = await itemsOf(context, tests, since === null, signal);
  if (!items.ok) return items;
  const { hasNextPage, endCursor } = page.data.results.pageInfo;
  const more = hasNextPage && endCursor !== null && endCursor !== cursor;
  const next = more
    ? { since, started, cursor: endCursor }
    : {
        since: new Date(Date.parse(started) - overlapMilliseconds).toISOString(),
        started: null,
        cursor: null,
      };
  return ok({
    items: items.value,
    next: feedPosition.parse(JSON.stringify(next)),
    complete: !more,
  });
}

/**
 * Builds the Vanta feeder: it sweeps every test, page by page, and turns each flip into a machine-written work item, open while the test fails and archived once it passes; with upstream set, a person's word deactivates the test's failing resources.
 * @param context The session, the clock and the mount's routing, internal repositories and upstream option.
 * @returns The feeder.
 */
export function vantaFeeder(context: VantaFeedContext): Feeder {
  const poll: Feeder['poll'] = (position, signal) => pollPage(context, position, signal);
  if (context.upstream !== true) return { machine: true, poll };
  return {
    machine: true,
    poll,
    silence: (silence, signal) => deactivateFailing(context, silence, signal),
  };
}
