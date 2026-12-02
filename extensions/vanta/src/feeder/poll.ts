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
import { changedAt, stateOf, Test } from './item';
import { itemsOf, readItem, type Changed } from './items';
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

/** How far back each sweep looks before the last one began, so a flip saved while it ran is not missed. */
export const overlapMilliseconds = 300_000;

/** The most items of split tests, <test>:<project>, the position remembers, and the longest id of one, so it stays well within 16 KiB. */
const splitLimit = 80;
const splitCharacters = 150;

const Position = z.strictObject({
  since: z.iso.datetime().nullable(),
  started: z.iso.datetime().nullable(),
  cursor: z.string().min(1).max(1000).nullable(),
  split: z.array(z.string().max(splitCharacters)).max(splitLimit).default([]),
});

type Position = z.output<typeof Position>;

const PageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().max(1000).nullable() });

const Page = z.object({
  results: z.object({ data: z.array(z.unknown()).max(pageSize), pageInfo: PageInfo }),
});

const listCall: Call = { operation: 'tests.list', target: undefined };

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
 * Reads one page of tests in the current sweep and makes items of the tests that flipped: failing tests open, passing tests archive, and so does each project's part of a split test that no longer fails there.
 * shortcut: the position remembers at most 80 items of split tests, so one past that bound is not archived when its test passes; keep the set in mount state when a mount holds more.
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
    split: [],
  });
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
  const read = await itemsOf(context, tests, { history: since === null, split: at.split }, signal);
  if (!read.ok) return read;
  const kept = read.value.split.filter((id) => id.length <= splitCharacters).slice(-splitLimit);
  const split = kept.length === 0 ? {} : { split: kept };
  const { hasNextPage, endCursor } = page.data.results.pageInfo;
  const more = hasNextPage && endCursor !== null && endCursor !== cursor;
  const next = more
    ? { since, started, cursor: endCursor, ...split }
    : {
        since: new Date(Date.parse(started) - overlapMilliseconds).toISOString(),
        started: null,
        cursor: null,
        ...split,
      };
  return ok({
    items: read.value.items,
    next: feedPosition.parse(JSON.stringify(next)),
    complete: !more,
  });
}

/**
 * Builds the Vanta feeder: it sweeps every test, page by page, and turns each flip into machine-written work items, one per project its failing resources are in, open while the test fails and archived once it passes; it reads one failing test by its id or link; with upstream set, a person's word deactivates an item's failing resources.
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
