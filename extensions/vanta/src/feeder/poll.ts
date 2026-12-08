import {
  err,
  feedPosition,
  ok,
  savedPosition,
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
import type { SiteChecker } from '../site/check';
import { changedAt, stateOf, Test } from './item';
import { itemsOf, readItem } from './items';
import { raisedCharacters, raisedLimit, type Changed } from './raised';
import { deactivateFailing } from './silence';

/** The tests whose failing pull requests merged in an internal repository without an approval are deactivated in Vanta, never filed, and the reason Vanta records. */
interface InternalPulls {
  readonly tests: readonly string[];
  readonly reason: string;
}

/** What the Vanta feeder is built from: its session, the clock and, when the mount sets them, how resources route, which repositories are internal, whether a person's word closes findings in Vanta, which tests deactivate internal merges, the GitHub reader that finds them, the checker of failing websites and the mount's log. */
export interface VantaFeedContext {
  readonly session: Session;
  readonly now: () => number;
  readonly placement?: Placement;
  readonly internalRepositories?: readonly string[];
  readonly upstream?: boolean;
  readonly internalPulls?: InternalPulls;
  readonly github?: GithubReader;
  readonly site?: SiteChecker;
  readonly log?: Logger;
}

/** The tests asked for in one page. */
export const pageSize = 100;

/** How far back each sweep looks before the last one began, so a flip saved while it ran is not missed. */
export const overlapMilliseconds = 300_000;

const Position = z.strictObject({
  since: z.iso.datetime().nullable(),
  started: z.iso.datetime().nullable(),
  cursor: z.string().min(1).max(1000).nullable(),
  raised: z
    .array(z.tuple([z.string().max(raisedCharacters), z.string().max(8)]))
    .max(raisedLimit)
    .default([]),
});

type Position = z.output<typeof Position>;

const PageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(1000).nullable() });

const Page = z.object({
  results: z.object({ data: z.array(z.unknown()).max(pageSize), pageInfo: PageInfo }),
});

const listCall: Call = { operation: 'tests.list', target: undefined };

/**
 * Tells how a test takes part in this sweep: the first sweep takes every failing test as history; later sweeps take every test that flipped since the last one began, and every test that keeps failing, whose resources may have changed, except one that deactivates internal pull requests, since each read of it may cost GitHub searches.
 * @param context The tests that deactivate internal pull requests.
 * @param test The test.
 * @param since When the last sweep began, less the overlap; null in the first sweep.
 * @returns The test, or nothing when it takes no part.
 */
function changedOf(
  { internalPulls }: VantaFeedContext,
  test: Test,
  since: string | null,
): readonly Changed[] {
  const state = stateOf(test);
  if (state === undefined) return [];
  const flipped =
    since === null ? state === 'open' : Date.parse(changedAt(test)) >= Date.parse(since);
  if (flipped) return [{ test, state, flipped }];
  const keeps = state === 'open' && !internalPulls?.tests.includes(test.id);
  return keeps ? [{ test, state, flipped }] : [];
}

/**
 * Reads one page of tests in the current sweep and makes items of the tests that flipped, or that keep failing with other resources: failing tests open, passing tests archive, and so does each project's part of a split test that no longer fails there.
 * shortcut: the position remembers at most 80 open items, so past that a project's part is not archived when its test passes, and a test that keeps failing is not raised again; keep the set in mount state when a mount holds more.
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
  const at = savedPosition(Position, position, {
    since: null,
    started: null,
    cursor: null,
    raised: [],
  });
  const { since, cursor } = at;
  const moment = new Date(context.now()).toISOString();
  const started = at.started ?? moment;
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
    return parsed.success ? changedOf(context, parsed.data, since) : [];
  });
  const sweep = {
    history: since === null,
    raised: new Map(at.raised),
    placement: context.placement ?? { places: {} },
    at: moment,
  };
  const read = await itemsOf(context, tests, sweep, signal);
  if (!read.ok) return read;
  const kept = [...read.value.raised].filter(([id]) => id.length <= raisedCharacters);
  const raised = kept.length === 0 ? {} : { raised: kept.slice(-raisedLimit) };
  const { hasNextPage, endCursor } = page.data.results.pageInfo;
  const more = hasNextPage && endCursor !== null && endCursor !== cursor;
  const next = more
    ? { since, started, cursor: endCursor, ...raised }
    : {
        since: new Date(Date.parse(started) - overlapMilliseconds).toISOString(),
        started: null,
        cursor: null,
        ...raised,
      };
  return ok({
    items: read.value.items,
    next: feedPosition.parse(JSON.stringify(next)),
    complete: !more,
  });
}

/**
 * Builds the Vanta feeder: it sweeps every test, page by page, and turns each flip, and each change of what fails a test, into machine-written work items, one per project its failing resources are in, open while the test fails and archived once it passes; it reads one failing test by its id or link; with upstream set, a person's word deactivates an item's failing resources.
 * @param context The session, the clock and the mount's routing, internal repositories and upstream option.
 * @returns The feeder.
 */
export function vantaFeeder(context: VantaFeedContext): Feeder {
  const feeder: Feeder = {
    machine: true,
    poll: (position, signal) => pollPage(context, position, signal),
    item: (reference, signal) => readItem(context, reference, signal),
  };
  if (context.upstream !== true) return feeder;
  return { ...feeder, silence: (silence, signal) => deactivateFailing(context, silence, signal) };
}
