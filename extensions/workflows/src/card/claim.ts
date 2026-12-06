import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import type { Jump, LocalContext } from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { coveredText, landedText } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import {
  changedFilesLimit,
  changedRangesLimit,
  type ChangedLines,
  type Halt,
  type Vetted,
} from '../shared/state';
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

/**
 * Claims the run's branch before anything is pushed, under the project's claim lock and in the step's own transaction: a change a pull request merged since the run's base already makes, or one closed without merging lately makes, unless a person asked again on the card, ends the run declined as covered, with the card told which pull request and, for a closed one, who closed it; a change whose lines another open run already claimed or pushed ends the run declined as covered: its card and the person who started it hear which run and pull request make that change, its thread, when it posted one, hears that it was cancelled, and no other channel is told; any other change records the claim, so the run that claims first pushes and a run that claimed already is never stopped here.
 * @param ports The ports.
 * @param context The step's context, whose transaction holds the lock and stores the claim.
 * @param state The vetted state.
 * @returns The state with its claim, or the jump that ends the run as covered.
 */
export async function claimed(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Vetted>,
): Promise<Result<z.infer<typeof Vetted> | Jump<'ended', z.infer<typeof Halt>>, CallFailure>> {
  if (state.claimed === true) return ok(state);
  const { landed } = state;
  if (
    landed !== undefined &&
    (landed.state === 'merged' || state.input.instruction === undefined)
  ) {
    const found = problem(errors, 'error_change_covered', {
      title: landed.title,
      pull: landed.url,
    });
    return ok(await halted(ports, context, state, landedText(landed), found));
  }
  const own = state.rounds.at(-1)?.hunks ?? [];
  const claims = await ports.claims(context);
  const covering = claims.find((claim) => overlapping(own, claim.hunks));
  if (covering === undefined) return ok({ ...state, claimed: true });
  const found = problem(errors, 'error_change_covered', {
    title: covering.title,
    pull: covering.pull ?? 'no pull request yet',
  });
  const text = coveredText(covering.title, covering.pull);
  return ok(await halted(ports, context, state, text, found));
}
