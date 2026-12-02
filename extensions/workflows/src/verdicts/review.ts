import type { z } from 'zod';
import { sentence } from '../shared/messages';
import type { Finding as FindingSchema, RoundFacts as RoundSchema } from '../shared/state';

/** The review loop's limits: scope fixed by design, growth as the project's `[workflows."card.to-pr"]` knobs set it, and the rounds before it stops, which `review_passes` sets. */
export type ReviewLimits = {
  readonly scope: 'plan_paths_plus_round1';
  readonly maxGrowthRatio: number;
  readonly maxExtraFiles: number;
  readonly passes: number;
};

/** The review loop's limits, with the default growth and three rounds. */
export const reviewLimits: ReviewLimits = {
  scope: 'plan_paths_plus_round1',
  maxGrowthRatio: 1.5,
  maxExtraFiles: 2,
  passes: 3,
};

/** The most changed lines a change may have for a second review that finds nothing to keep the first round's risk instead of running the bouncer again. */
export const smallChangeLines = 50;

/**
 * Counts the added and removed lines of a diff, leaving out its file headers.
 * @param diff The diff text.
 * @returns How many lines it adds or removes.
 */
export function changedLines(diff: string): number {
  return diff.split('\n').filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---) /.test(line))
    .length;
}

/** One reviewer finding. */
export type Finding = z.infer<typeof FindingSchema>;

/** The recorded facts of one review round. */
export type RoundFacts = z.infer<typeof RoundSchema>;

/** A finding the bouncer could not reproduce, and why it was dropped. */
export type DroppedFinding = RoundFacts['dropped'][number];

/** The fingerprint of the slot's tree after a round, or a marker that it failed to compute. */
export type Fingerprint = RoundFacts['fingerprint'];

/** Why the review loop stopped: clean, a review that could not read the change, stuck on scope, growth or a tree seen before, or out of rounds. */
export type LoopStop =
  | { readonly kind: 'clean' }
  | { readonly kind: 'passes'; readonly rounds: number }
  | { readonly kind: 'unreviewed'; readonly reason: string }
  | { readonly kind: 'scope'; readonly paths: readonly string[] }
  | { readonly kind: 'growth'; readonly lines: number; readonly files: number }
  | { readonly kind: 'no_progress'; readonly fingerprint: string };

/** A stop short of clean: Edgar gives the fixer one more round by itself, and the next such stop ends the run declined. */
export type ParkedStop = Exclude<LoopStop, { readonly kind: 'clean' }>;

/** What the loop does next. */
export type NextRound =
  | { readonly continue: true }
  | { readonly continue: false; readonly stop: LoopStop };

const testFolders = new Set(['test', 'tests', '__tests__', 'spec', 'specs']);

const testNames = [/[._](test|spec)\.[A-Za-z0-9]+$/, /^test_[^/]+\.py$/];

/**
 * Tells a test file by its path: a folder named test, tests, __tests__, spec or specs, or a file named
 * `*.test.*`, `*.spec.*`, `*_test.*`, `*_spec.*` or `test_*.py`.
 * @param path A path relative to the repository root.
 * @returns Whether the path is a test file.
 */
export function isTestFile(path: string): boolean {
  const parts = path.split('/');
  const name = parts.at(-1) ?? '';
  return (
    parts.slice(0, -1).some((part) => testFolders.has(part)) ||
    testNames.some((pattern) => pattern.test(name))
  );
}

/**
 * Lists the paths the fixer touched outside the plan's paths, round 1's paths and test files.
 * @param history The rounds so far, never empty.
 * @param plan The plan's expected paths.
 * @returns The paths outside the scope.
 */
function outsideScope(history: readonly RoundFacts[], plan: ReadonlySet<string>): string[] {
  const first = new Set(history[0]?.changedPaths);
  const last = history.at(-1)?.changedPaths ?? [];
  return last.filter((path) => !plan.has(path) && !first.has(path) && !isTestFile(path));
}

/**
 * Finds a growth stop: more diff lines than the ratio allows over round 1, or too many files beyond the plan.
 * @param history The rounds so far, never empty.
 * @param limits The loop's limits.
 * @param plan The plan's expected paths.
 * @returns The growth stop, or undefined.
 */
function growth(
  history: readonly RoundFacts[],
  limits: ReviewLimits,
  plan: ReadonlySet<string>,
): LoopStop | undefined {
  const lines = history.at(-1)?.diffLines ?? 0;
  const extra = (history.at(-1)?.changedPaths ?? []).filter(
    (path) => !plan.has(path) && !isTestFile(path),
  );
  const tooLong = lines > limits.maxGrowthRatio * (history[0]?.diffLines ?? 0);
  if (!tooLong && extra.length <= limits.maxExtraFiles) return undefined;
  return { kind: 'growth', lines, files: extra.length };
}

/**
 * Compares the last fingerprint with every earlier round's, so a loop that comes back to a tree it had
 * (A, B, A) stops as surely as one that stands still; one that failed to compute never compares equal.
 * @param history The rounds so far.
 * @returns The no-progress stop, or undefined.
 */
function noProgress(history: readonly RoundFacts[]): LoopStop | undefined {
  const after = history.at(-1)?.fingerprint;
  if (after?.kind !== 'computed') return undefined;
  const seen = history
    .slice(0, -1)
    .some(
      (facts) => facts.fingerprint.kind === 'computed' && facts.fingerprint.value === after.value,
    );
  return seen ? { kind: 'no_progress', fingerprint: after.value } : undefined;
}

/**
 * Decides the next review round from recorded facts only. Clean wins, then scope, growth and no
 * progress, then the round limit, so a loop with findings left after its last allowed round stops. Takes the plan's paths beside the design's two arguments, since scope and growth
 * are measured against them.
 * @param history The rounds so far, numbered from 1 in order; anything else is a bug and throws.
 * @param limits The loop's limits.
 * @param planPaths The plan's expected paths.
 * @returns Go on, or the stop.
 */
export function nextRound(
  history: readonly RoundFacts[],
  limits: ReviewLimits,
  planPaths: readonly string[],
): NextRound {
  if (history.some((facts, index) => facts.round !== index + 1))
    throw new Error('review rounds must be numbered from 1 in order');
  const last = history.at(-1);
  if (last === undefined) return { continue: true };
  if (last.unreviewed !== null)
    return { continue: false, stop: { kind: 'unreviewed', reason: last.unreviewed } };
  if (last.reReviewed && last.upheld.length === 0)
    return { continue: false, stop: { kind: 'clean' } };
  const plan = new Set(planPaths);
  const paths = outsideScope(history, plan);
  const stop: LoopStop | undefined =
    paths.length > 0
      ? { kind: 'scope', paths }
      : (growth(history, limits, plan) ?? noProgress(history));
  if (stop !== undefined) return { continue: false, stop };
  if (history.length >= limits.passes)
    return { continue: false, stop: { kind: 'passes', rounds: history.length } };
  return { continue: true };
}

/**
 * Names up to three paths, then how many more, so a question stays short.
 * @param paths The paths.
 * @returns The paths as words.
 */
function namePaths(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

/**
 * Says in the first person what stopped the loop, as the start of a sentence.
 * @param stop The stop.
 * @returns The clause, with no full stop.
 */
function describeStop(stop: Exclude<ParkedStop, { readonly kind: 'unreviewed' }>): string {
  switch (stop.kind) {
    case 'scope':
      return `My fixes changed files outside the plan (${namePaths(stop.paths)})`;
    case 'growth': {
      const files = stop.files === 1 ? '1 file' : `${stop.files} files`;
      const outside = stop.files === 0 ? '' : ` and ${files} outside the plan`;
      return `My fixes grew the change to ${stop.lines} lines${outside}`;
    }
    case 'no_progress':
      return 'My last fix brought the code back to an earlier version';
    case 'passes':
      return `I ran ${stop.rounds} review rounds, as many as this workspace allows`;
    default:
      stop satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Says how many review findings are still open.
 * @param count The findings still upheld.
 * @returns The clause, with no full stop.
 */
function findingsLeft(count: number): string {
  if (count === 0) return 'no review finding is left';
  if (count === 1) return 'one review finding is still open';
  return `${count} review findings are still open`;
}

/**
 * Says why the review loop stopped short of clean, for the card when the run ends declined: a review that could not read the change says why; any other stop says what stopped it, how many findings are left, and the first of them.
 * @param stop The stop.
 * @param left The findings still upheld.
 * @returns The reason, one or two sentences.
 */
export function parkReason(stop: ParkedStop, left: readonly Finding[]): string {
  if (stop.kind === 'unreviewed')
    return `I couldn't review my change, so nobody has checked it. ${sentence(stop.reason)}`;
  const first = left[0];
  const named = first === undefined ? '' : `: ${first.summary}`;
  return sentence(`${describeStop(stop)}, and ${findingsLeft(left.length)}${named}`);
}
