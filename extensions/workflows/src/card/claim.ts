import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { coveredText, landedText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import {
  changedFilesLimit,
  changedRangesLimit,
  nearLimit,
  Vetted,
  type ChangedLines,
  type Halt,
  type NearChange,
} from '../shared/state';
import { carried } from '../shared/reply';
import { halted } from './tracker';

/** One changed range of a file: its first base line and how many base lines it replaces. */
type LineRange = ChangedLines['ranges'][number];

/**
 * Keeps the changed lines a round can store: a file with more ranges than the limit is kept whole, and only the first files up to the limit are kept.
 * shortcut: the files past the limit are left out, so a change of more files can still repeat lines of one left out; raise the limit once changes that large are common.
 * @param hunks The changed lines of each file, in the diff's order.
 * @returns The changed lines to store.
 */
export function bounded(hunks: readonly ChangedLines[]): ChangedLines[] {
  return hunks.slice(0, changedFilesLimit).map(({ path, ranges }) => ({
    path,
    ranges: ranges.length > changedRangesLimit ? [] : [...ranges],
  }));
}

/**
 * Whether two changed ranges of one file touch the same base lines: two replaced ranges that share a line, an insertion after a line that a replaced range holds, or two insertions of the same lines after the same line; two insertions of different lines at one spot, such as two new entries at the end of a list, do not overlap.
 * @param left One range.
 * @param right The other range.
 * @returns True when they overlap.
 */
function crosses(left: LineRange, right: LineRange): boolean {
  if (left.count === 0 && right.count === 0)
    return left.start === right.start && left.added === right.added;
  if (left.count === 0) return right.start <= left.start && left.start < right.start + right.count;
  if (right.count === 0) return crosses(right, left);
  return left.start < right.start + right.count && right.start < left.start + left.count;
}

/**
 * Whether two changes touch the same base lines of a file they both change; a file kept whole overlaps any change to it.
 * shortcut: the line numbers of both changes are read as of the same base, also when one run's base is a later commit; a commit between them that moves lines can hide or fake an overlap.
 * @param own The changed lines of one change.
 * @param other The changed lines of the other.
 * @returns True when they overlap.
 */
export function overlapping(own: readonly ChangedLines[], other: readonly ChangedLines[]): boolean {
  return own.some((file) =>
    other.some(
      (theirs) =>
        theirs.path === file.path &&
        (file.ranges.length === 0 ||
          theirs.ranges.length === 0 ||
          file.ranges.some((range) => theirs.ranges.some((their) => crosses(range, their)))),
    ),
  );
}

/** How another change stands against the run's: the same change on every range the run changes, some of the same lines changed differently, a shared file whose changed lines cannot be read, or apart. */
export type Likeness = 'same' | 'different' | 'unknown' | 'apart';

/**
 * Tells how another change stands against the run's: the same only when every range the run changes is in the other change with the same base lines and the same added lines, by their hash; a file either side keeps whole, added or deleted whole or past the range limit, is unknown, never the same; lines that overlap otherwise are different.
 * @param own The run's changed lines.
 * @param other The other change's changed lines.
 * @returns How they stand.
 */
export function likeness(own: readonly ChangedLines[], other: readonly ChangedLines[]): Likeness {
  const theirsOf = (path: string) => other.find((file) => file.path === path);
  const shared = own.filter((file) => theirsOf(file.path) !== undefined);
  if (shared.length === 0) return 'apart';
  if (shared.some((file) => file.ranges.length === 0 || theirsOf(file.path)?.ranges.length === 0))
    return 'unknown';
  if (!overlapping(own, other)) return 'apart';
  const same = own.every((file) =>
    file.ranges.every((range) =>
      theirsOf(file.path)?.ranges.some(
        (their) =>
          their.start === range.start && their.count === range.count && their.added === range.added,
      ),
    ),
  );
  return same ? 'same' : 'different';
}

/** How long a run waits between checks of the open runs that change some of its lines differently, in seconds. */
export const overlapCheckSeconds = 30 * 60;

/** How long a run waits in all for those runs before it goes on anyway, in seconds. */
const overlapWaitSeconds = 3 * 24 * 3600;

/** Where the claim sends the run: the branch, the wait for other open runs, or its end as covered. */
type ClaimNext =
  | Jump<'branch', z.infer<typeof Vetted>>
  | Jump<'overlap-wait', z.infer<typeof Vetted>>
  | Jump<'ended', z.infer<typeof Halt>>;

/**
 * Ends the run as covered when the check before the claim found a pull request that provably makes the same change: always for a merged one, and for one closed without merging unless a team member asked again on the card after it was closed.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The vetted state.
 * @returns The jump that ends the run, or undefined when it goes on.
 */
async function landedEnd(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Vetted>,
): Promise<Jump<'ended', z.infer<typeof Halt>> | undefined> {
  const { landed } = state;
  if (landed === undefined) return undefined;
  const asked = state.input.instructedAt;
  const askedAfter = asked !== undefined && Date.parse(asked) > Date.parse(landed.closedAt);
  if (landed.state === 'closed' && askedAfter) return undefined;
  const found = problem(errors, 'error_change_covered', { title: landed.title, pull: landed.url });
  return halted(ports, context, state, landedText(landed), found);
}

/**
 * Sends a run that no other change covers on: to the branch, with its claim, when no open run changes its lines differently or the wait for them ran out, which keeps them for the pull request to name; otherwise to the wait, counted from its first.
 * @param ports The ports.
 * @param state The vetted state.
 * @param near The open runs that change some of its lines differently.
 * @returns Where it goes.
 */
function onward(
  ports: CardPorts,
  state: z.infer<typeof Vetted>,
  near: readonly z.infer<typeof NearChange>[],
): ClaimNext {
  const { waiting, ...rest } = state;
  if (near.length === 0) return new Jump('branch', { ...rest, claimed: true });
  const since = waiting?.since ?? ports.now().toISOString();
  const kept = { ...rest, waiting: { since, near: [...near] } };
  if (ports.now().getTime() - Date.parse(since) < overlapWaitSeconds * 1000)
    return new Jump('overlap-wait', kept);
  return new Jump('branch', { ...kept, claimed: true });
}

/**
 * Claims the run's branch before anything is pushed, under the project's claim lock and in the step's own transaction. A pull request the check before found to make the same change ends the run declined as covered, as `landedEnd` says. Another open run that claimed or pushed the very same change on every range this run changes ends it the same way: its card and the person who started it hear which run and pull request make that change, its thread, when it posted one, hears that it was cancelled, and no other channel is told. An open run that changes some of the same lines differently never covers it: the run waits silently and checks again every 30 minutes, for up to 3 days, then goes on and names it on its pull request. A shared file whose lines cannot be read covers nothing and is noted on the run's log. Any other change records the claim, so the run that claims first pushes and a run that claimed already is never stopped here.
 * @param ports The ports.
 * @param context The step's context, whose transaction holds the lock and stores the claim.
 * @param state The vetted state.
 * @returns The jump to the branch with the claim, to the wait, or to the end as covered.
 */
export async function claimed(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Vetted>,
): Promise<Result<ClaimNext, CallFailure>> {
  if (state.claimed === true) return ok(new Jump('branch', state));
  const end = await landedEnd(ports, context, state);
  if (end !== undefined) return ok(end);
  const own = state.rounds.at(-1)?.hunks ?? [];
  const claims = (await ports.claims(context)).map((claim) => ({
    claim,
    likeness: likeness(own, claim.hunks),
  }));
  const covering = claims.find((entry) => entry.likeness === 'same')?.claim;
  if (covering !== undefined) {
    const pull = covering.pull ?? 'no pull request yet';
    const found = problem(errors, 'error_change_covered', { title: covering.title, pull });
    const text = coveredText(covering.title, covering.pull);
    return ok(await halted(ports, context, state, text, found));
  }
  for (const { claim } of claims.filter((entry) => entry.likeness === 'unknown'))
    ports.unchecked(context, problem(errors, 'error_change_unknown', { title: claim.title }));
  const near = claims
    .filter((entry) => entry.likeness === 'different')
    .slice(0, nearLimit)
    .map(({ claim }) => ({
      title: claim.title,
      ...(claim.pull === undefined ? {} : { url: claim.pull }),
    }));
  return ok(onward(ports, state, near));
}

/**
 * After the wait for other open runs: goes back to the check before the claim with the state the wait kept, so both checks read afresh.
 * @param ports The ports.
 * @param context The step's context.
 * @returns The jump back, or the failure to read the kept state.
 */
export async function overlapRechecked(
  ports: CardPorts,
  context: LocalContext,
): Promise<Result<Jump<'landed', z.infer<typeof Vetted>>, CallFailure>> {
  const state = await carried(ports, context, 'overlap-wait', Vetted);
  return state.ok ? ok(new Jump('landed', state.value)) : state;
}
