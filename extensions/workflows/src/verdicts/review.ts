import { diffGitPath, diffHeaderPath } from '@edgar/core';
import type { z } from 'zod';
import { sentence } from '../shared/messages';
import type {
  DiffStat as DiffStatSchema,
  Finding as FindingSchema,
  RoundFacts as RoundSchema,
} from '../shared/state';

/** The review loop's limits: growth as the project's `[workflows."card.to-pr"]` knobs set it, and the rounds after which only findings that shrink keep it going, which `review_passes` sets. */
export type ReviewLimits = {
  readonly maxGrowthRatio: number;
  readonly maxExtraFiles: number;
  readonly passes: number;
};

/** The review loop's limits, with the default growth and three rounds. */
export const reviewLimits: ReviewLimits = {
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

/** The most changed files whose paths the size of a change names; it counts every file past them. */
export const statPathLimit = 100;

/**
 * Measures the change's whole diff against the base: the files it changes, by their `diff --git` lines, each named by the path the change leaves it at, up to the limit, as its `---` and `+++` lines name it or else its `diff --git` line, decoded when git quoted it, and the lines its hunks add and remove, so a file's own `---` and `+++` header lines never count and a hunk line that starts with them does.
 * @param diff The diff against the base.
 * @returns The size, cut when the diff was.
 */
export function diffStat(diff: { readonly text: string; readonly cut: boolean }): DiffStat {
  const stat = { files: 0, added: 0, removed: 0, cut: diff.cut };
  const paths: (string | undefined)[] = [];
  const named = (): boolean => stat.files > 0 && stat.files <= statPathLimit;
  let inHunk = false;
  for (const line of diff.text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      stat.files += 1;
      if (named()) paths.push(diffGitPath(line));
      inHunk = false;
    } else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) stat.added += 1;
    else if (inHunk && line.startsWith('-')) stat.removed += 1;
    else if (!inHunk && named()) paths[paths.length - 1] = diffHeaderPath(line) ?? paths.at(-1);
  }
  return { ...stat, paths: paths.filter((path) => path !== undefined) };
}

/**
 * Tells whether the next review round reviews only what the last fix changed: the project turns `full_first_review` on, a round saved the checkout, the last round upheld findings for the fixer, and the next round comes before the one `review_passes` allows last, which, like every round after it, reviews the whole change.
 * @param rounds The rounds before the next one.
 * @param passes The rounds `review_passes` allows.
 * @param fullFirst Whether the project turns `full_first_review` on.
 * @param saved The commit the last round saved, if any.
 * @returns True when the next round reviews only the fix.
 */
export function reviewsFixOnly(
  rounds: readonly RoundFacts[],
  passes: number,
  fullFirst: boolean,
  saved: string | undefined,
): boolean {
  const fixed = rounds.at(-1)?.upheld.some(drives) ?? false;
  return fullFirst && saved !== undefined && fixed && rounds.length + 1 < passes;
}

/** The most checks only a person can run that a run keeps. */
const personCheckLimit = 50;

/** The most real defects outside the change that a run keeps. */
const outsideLimit = 50;

/** What `recordedRuns` reads: Edgar's own checks with their commands, and the review rounds. */
type RunSources = {
  readonly verify: {
    readonly checks: readonly { readonly name: string; readonly verdict: string }[];
  };
  readonly project: { readonly checks: readonly { readonly name: string; readonly run: string }[] };
  readonly rounds: readonly RoundFacts[];
  readonly personChecks?: readonly Finding[];
};

/** The runs recorded on the tree a verdict judges, by id, with what a lift that cites one is checked against: the command of each of Edgar's own checks that passed, by its run id, and the checks only a person can run. */
export type RecordedRuns = ReadonlyMap<string, string> & {
  readonly commands: ReadonlyMap<string, string>;
  readonly checks: readonly Finding[];
};

/**
 * Tells whether a card run's pull request head is still the tree the last review round and Edgar's checks read: no CI fix, catch-up or hand-over pushed since. A card run whose review loop stopped short of clean ships the tree its last round read, as `restored` puts back after a fixer's refusal, so the stop changes nothing here.
 * @param state The CI fixes, catch-ups and hand-overs pushed.
 * @returns Whether runs recorded there still speak for the head.
 */
export function reviewedTree(state: {
  readonly repairs: number;
  readonly catchUp: { readonly count: number };
  readonly handed?: number | undefined;
}): boolean {
  return state.repairs === 0 && state.catchUp.count === 0 && state.handed === undefined;
}

/**
 * Lists the runs recorded on the tree a verdict judges, each under the id a verifier cites to lift a check only a person can run with it: `verify:<check>` for each of Edgar's own checks that passed, with its command, and `bounce:<round>:<finding>` for what the bouncer ran for each finding it upheld in the last round, which shows a defect or a check's own failed attempt, so only the passed checks' commands can lift one. A tree that changed since, as after a push no round read, has none.
 * @param state Edgar's checks, the project's commands, the review rounds and the checks carried across a plan sent back.
 * @param sameTree Whether the tree judged is the one the last round and the checks read.
 * @returns What each run ran and showed, by its id, with the passed checks' commands and the checks only a person can run.
 */
export function recordedRuns(state: RunSources, sameTree: boolean): RecordedRuns {
  const checks = personFindings(state);
  if (!sameTree) return Object.assign(new Map<string, string>(), { commands: new Map(), checks });
  const commands = new Map(state.project.checks.map((check) => [check.name, check.run]));
  const passed = state.verify.checks.filter((check) => check.verdict === 'passed');
  const verified = passed.map((check): [string, string] => [
    `verify:${check.name}`,
    `\`${commands.get(check.name) ?? 'command unknown'}\` passed`,
  ]);
  const ran = passed.flatMap((check): [string, string][] => {
    const command = commands.get(check.name)?.trim() ?? '';
    return command === '' ? [] : [[`verify:${check.name}`, command]];
  });
  const last = state.rounds.at(-1);
  const findings = last === undefined ? [] : [...last.upheld, ...(last.personChecks ?? [])];
  const bounced = findings.flatMap((finding): [string, string][] =>
    last === undefined || finding.evidence === undefined
      ? []
      : [[`bounce:${last.round}:${finding.id}`, finding.evidence]],
  );
  return Object.assign(new Map([...verified, ...bounced]), { commands: new Map(ran), checks });
}

/**
 * Lists each check only a person can run that a run holds, once by path and summary: those carried across a plan sent back, then each review round's, oldest first, so a check upheld in an earlier round, or before the plan went back, is never lost.
 * @param state The run's review rounds and the checks it carried across a plan sent back.
 * @returns The checks.
 */
export function personFindings(state: {
  readonly rounds: readonly RoundFacts[];
  readonly personChecks?: readonly Finding[];
}): Finding[] {
  const all = [
    ...(state.personChecks ?? []),
    ...state.rounds.flatMap((round) => round.personChecks ?? []),
  ];
  const key = (finding: Finding) => `${finding.path}\n${finding.summary}`;
  const keys = all.map(key);
  return all
    .filter((finding, index) => keys.indexOf(key(finding)) === index)
    .slice(0, personCheckLimit);
}

/**
 * Every review round a drafted change had, which its verifier's second look reads: its own, then those of each revision that handed a push over to it, numbered after them.
 * @param state The change's own rounds and the rounds handed over.
 * @returns The rounds, oldest first.
 */
export function everyRound(state: {
  readonly rounds: readonly RoundFacts[];
  readonly handedRounds?: readonly RoundFacts[];
}): RoundFacts[] {
  return [...state.rounds, ...(state.handedRounds ?? [])];
}

/** The size of the change's whole diff against the base. */
export type DiffStat = z.infer<typeof DiffStatSchema>;

/** One reviewer finding. */
export type Finding = z.infer<typeof FindingSchema>;

/** The recorded facts of one review round. */
export type RoundFacts = z.infer<typeof RoundSchema>;

/** A finding the bouncer dropped, why, and the kind of drop, which one stored before kinds existed lacks. */
export type DroppedFinding = RoundFacts['dropped'][number];

/** The kind of a drop: disproved, unreproduced, taste, duplicate, or a real defect outside the change. */
export type DropKind = NonNullable<DroppedFinding['kind']>;

/**
 * Tells whether an upheld finding keeps the review loop going: a blocker or a major, or one nobody rated, as a reply from before reviewers rated findings has; a minor or a suggestion never starts another round.
 * @param finding The finding.
 * @returns Whether it drives the loop.
 */
export function drives(finding: Finding): boolean {
  return (
    finding.severity === undefined || finding.severity === 'blocker' || finding.severity === 'major'
  );
}

/** How one round's upheld findings settle: those the fixer gets, and those left for later, which the pull request lists and no fix round answers. */
export interface Settled {
  readonly fix: readonly Finding[];
  readonly later: readonly Finding[];
}

/**
 * Settles one round's upheld findings: every finding that drives the loop goes to the fixer; a minor or a suggestion goes with them only in a round that has one, only the first time any round upholds it, and only in a file the first round's change touched; every other one is left for later, so minor findings never keep the loop going.
 * @param rounds The rounds so far.
 * @param index Which round, from 0.
 * @returns The findings to fix and those left for later.
 */
export function settled(rounds: readonly RoundFacts[], index: number): Settled {
  const left = leftBefore(rounds, index);
  const upheld = (rounds[index]?.upheld ?? []).filter((finding) => !left.has(findingKey(finding)));
  const seen = new Set(rounds.slice(0, index).flatMap((round) => round.upheld.map(findingKey)));
  const own = new Set(rounds[0]?.changedPaths ?? []);
  const driving = upheld.some(drives);
  const fix = upheld.filter(
    (finding) =>
      drives(finding) || (driving && !seen.has(findingKey(finding)) && own.has(finding.path)),
  );
  return { fix, later: upheld.filter((finding) => !fix.includes(finding)) };
}

/**
 * Lists the findings a fixer left in each round, by the ids its reply named.
 * @param round The round.
 * @returns The findings it left.
 */
function leftIn(round: RoundFacts): Finding[] {
  return round.upheld.filter((finding) => round.left?.includes(finding.id) === true);
}

/**
 * Keys the findings a fixer left before a round, which no later round sends to the fixer again.
 * @param rounds The rounds so far.
 * @param index Which round, from 0.
 * @returns Their keys.
 */
function leftBefore(rounds: readonly RoundFacts[], index: number): ReadonlySet<string> {
  return new Set(rounds.slice(0, index).flatMap(leftIn).map(findingKey));
}

/**
 * Lists the blockers and majors a fixer left because they did not fit the growth budget or needed a change to the approved design, once by path and summary, oldest first: they stay open, and the change is held for them.
 * @param rounds The rounds so far.
 * @returns The findings left open.
 */
export function leftOf(rounds: readonly RoundFacts[]): Finding[] {
  const left = new Map<string, Finding>();
  for (const finding of rounds.flatMap(leftIn).filter(drives))
    if (!left.has(findingKey(finding))) left.set(findingKey(finding), finding);
  return [...left.values()];
}

/**
 * Lists what the review leaves open on the pull request: the findings the last round would send to the fixer and the blockers and majors a fixer left, once by path and summary, blockers first.
 * @param rounds The rounds so far, at least one.
 * @returns The open findings.
 */
export function openOf(rounds: readonly RoundFacts[]): Finding[] {
  const sent = settled(rounds, rounds.length - 1).fix;
  const keys = new Set(sent.map(findingKey));
  const open = [...sent, ...leftOf(rounds).filter((finding) => !keys.has(findingKey(finding)))];
  const rank = (finding: Finding): number => (finding.severity === 'blocker' ? 0 : 1);
  return open.toSorted((left, right) => rank(left) - rank(right));
}

/**
 * Measures what the change may still grow by before the loop stops for growth: lines over the ratio of round 1's, and files beyond the plan that are not tests.
 * @param rounds The rounds so far.
 * @param limits The loop's limits.
 * @param planPaths The plan's expected paths.
 * @returns The lines and files left, never below 0.
 */
export function budgetOf(
  rounds: readonly RoundFacts[],
  limits: Pick<ReviewLimits, 'maxGrowthRatio' | 'maxExtraFiles'>,
  planPaths: readonly string[],
): { readonly lines: number; readonly files: number } {
  const plan = new Set(planPaths);
  const last = rounds.at(-1);
  const extra = (last?.changedPaths ?? []).filter((path) => !plan.has(path) && !isTestFile(path));
  const lines =
    Math.floor(limits.maxGrowthRatio * (rounds[0]?.diffLines ?? 0)) - (last?.diffLines ?? 0);
  return { lines: Math.max(0, lines), files: Math.max(0, limits.maxExtraFiles - extra.length) };
}

/**
 * Lists every finding a round left for later, and each minor one a fixer left, once by path and summary, oldest first.
 * @param rounds The rounds so far.
 * @returns The findings left for later.
 */
export function laterOf(rounds: readonly RoundFacts[]): Finding[] {
  const later = new Map<string, Finding>();
  const leftMinor = rounds.flatMap(leftIn).filter((finding) => !drives(finding));
  rounds.forEach((_round, index) => {
    for (const finding of settled(rounds, index).later)
      if (!later.has(findingKey(finding))) later.set(findingKey(finding), finding);
  });
  for (const finding of leftMinor)
    if (!later.has(findingKey(finding))) later.set(findingKey(finding), finding);
  return [...later.values()];
}

/**
 * Tells whether an upheld finding blocks shipping: a blocker, or one nobody rated, as a reply from before reviewers rated findings has; a major, minor or suggestion still open is listed, never blocking.
 * @param finding The finding.
 * @returns Whether it blocks.
 */
export function blocking(finding: Finding): boolean {
  return finding.severity === undefined || finding.severity === 'blocker';
}

/**
 * Lists the real defects the bouncer found that the change did not cause, in code it neither touches nor calls or already on the base commit, once by path and summary: those carried across a plan sent back, then each review round's, oldest first, which the run does not fix but never loses.
 * @param state The run's review rounds and the defects it carried across a plan sent back.
 * @returns The findings.
 */
export function outsideFindings(state: {
  readonly rounds: readonly RoundFacts[];
  readonly outsideDefects?: readonly Finding[];
}): Finding[] {
  const seen = new Set<string>();
  const dropped = state.rounds
    .flatMap((round) => round.dropped)
    .filter((entry) => entry.kind === 'unrelated' || entry.kind === 'preexisting')
    .map((entry) => entry.finding);
  return [...(state.outsideDefects ?? []), ...dropped]
    .filter((finding) => {
      const key = `${finding.path}\n${finding.summary}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, outsideLimit);
}

/** The fingerprint of the slot's tree after a round, or a marker that it failed to compute. */
export type Fingerprint = RoundFacts['fingerprint'];

/** Why the review loop stopped: clean, a review that could not read the change, stuck on growth, a tree seen before or the same findings again, or out of rounds with findings that did not shrink. */
export type LoopStop =
  | { readonly kind: 'clean' }
  | { readonly kind: 'passes'; readonly rounds: number }
  | { readonly kind: 'unreviewed'; readonly reason: string }
  | {
      readonly kind: 'growth';
      readonly lines: number;
      readonly files: number;
      readonly rounds: number;
    }
  | { readonly kind: 'no_progress'; readonly fingerprint: string }
  | { readonly kind: 'repeated' };

/** A stop short of clean: Edgar plans the change again with what the loop learned, until the run has planned again as often as it may. */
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
 * Finds a growth stop: more diff lines than the ratio allows over round 1, or too many files beyond the plan; on round 1 only the files can stop it, measured against the plan as the planner wrote it.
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
  return { kind: 'growth', lines, files: extra.length, rounds: history.length };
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
 * Names a round's upheld findings by path and summary, so two rounds compare by what they found, not by the ids the reviewer gave.
 * @param facts The round.
 * @returns The findings as one sorted list.
 */
function foundIn(facts: RoundFacts | undefined): string {
  return (facts?.upheld ?? [])
    .map((finding) => `${finding.path}\n${finding.summary}`)
    .sort()
    .join('\n\n');
}

/**
 * Names a finding by its exact path and its summary in a normal form, NFKC, lower case, each run of whitespace one space, trimmed and with no trailing full stop, question or exclamation mark, nor a space between them, so the same finding worded with other case or spacing in a later round is known again; numbers stay, so a finding about another count is another finding.
 * @param finding The finding.
 * @returns The key.
 */
export function findingKey(finding: Pick<Finding, 'path' | 'summary'>): string {
  const summary = finding.summary
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.!?]+$/, '');
  return `${finding.path}\n${summary}`;
}

/** A finding the bouncer may re-run from the command recorded last round: its id now, the id it had then, and the evidence recorded then. */
type Rerun = { readonly id: string; readonly earlier: string; readonly evidence: string };

/**
 * Lists the findings the bouncer may re-run from what the last round recorded: each one the last round upheld, not as a check only a person can run, with the same key and with evidence, in a file the last fix did not change and with evidence that names none of them; with the fix's paths unknown, none.
 * @param findings The findings of this round.
 * @param rounds The rounds before this one.
 * @param fixedPaths The paths the last fix changed, if known.
 * @returns The findings to re-run, in the order of this round's findings.
 */
export function rerunnable(
  findings: readonly Finding[],
  rounds: readonly RoundFacts[],
  fixedPaths: readonly string[] | undefined,
): Rerun[] {
  if (fixedPaths === undefined) return [];
  const fixed = new Set(fixedPaths);
  const recorded = new Map(
    (rounds.at(-1)?.upheld ?? []).flatMap((finding): [string, Omit<Rerun, 'id'>][] => {
      const { evidence, personCheck } = finding;
      if (evidence === undefined || personCheck === true || fixed.has(finding.path)) return [];
      if (fixedPaths.some((path) => evidence.includes(path))) return [];
      return [[findingKey(finding), { earlier: finding.id, evidence }]];
    }),
  );
  return findings.flatMap((finding) => {
    const found = finding.personCheck === true ? undefined : recorded.get(findingKey(finding));
    return found === undefined ? [] : [{ id: finding.id, ...found }];
  });
}

/**
 * Finds a review that upheld the same findings as the round before, so a fix that changed nothing the reviewer cares about stops.
 * @param history The rounds so far.
 * @returns The repeated stop, or undefined.
 */
function repeated(history: readonly RoundFacts[]): LoopStop | undefined {
  const before = history.at(-2);
  if (before === undefined) return undefined;
  const found = foundIn(history.at(-1));
  return found !== '' && found === foundIn(before) ? { kind: 'repeated' } : undefined;
}

/**
 * Tells whether the last round upheld fewer findings than the round before, so the fixer is still getting somewhere.
 * @param history The rounds so far.
 * @returns True when the findings shrank.
 */
function shrinking(history: readonly RoundFacts[]): boolean {
  const before = history.at(-2);
  const last = history.at(-1);
  return before !== undefined && last !== undefined && last.upheld.length < before.upheld.length;
}

/**
 * Decides the next review round from recorded facts only, counting only the findings that drive the loop: a round whose upheld findings are all minor or suggestions, or that a fixer left before, is clean, and those findings are left for later or held open. Clean wins, then growth, a tree seen before and the same findings again, then the round limit, past which only findings that shrink every round keep the loop going. A round that upheld nothing, as one whose reviewer could not read the change or one that reviewed only a fix, sends no fixer, so the next round reviews the same tree: the tree, the findings and their count are compared only with the rounds that upheld some, while every round counts toward the limit, with the rounds of the plans before a replan, though never so many that a new plan gets no fix round. Takes the plan's paths beside the design's two arguments, since growth is measured against them.
 * @param history The rounds so far, numbered from 1 in order; anything else is a bug and throws.
 * @param limits The loop's limits.
 * @param planPaths The plan's expected paths.
 * @param earlier The review rounds of the plans before a replan.
 * @returns Go on, or the stop.
 */
export function nextRound(
  history: readonly RoundFacts[],
  limits: ReviewLimits,
  planPaths: readonly string[],
  earlier = 0,
): NextRound {
  if (history.some((facts, index) => facts.round !== index + 1))
    throw new Error('review rounds must be numbered from 1 in order');
  const driven = history.map((facts, index) => {
    const left = leftBefore(history, index);
    const upheld = facts.upheld.filter(
      (finding) => drives(finding) && !left.has(findingKey(finding)),
    );
    return { ...facts, upheld };
  });
  const last = driven.at(-1);
  if (last === undefined) return { continue: true };
  if (last.unreviewed !== null)
    return { continue: false, stop: { kind: 'unreviewed', reason: last.unreviewed } };
  if (last.reReviewed && last.upheld.length === 0)
    return { continue: false, stop: { kind: 'clean' } };
  const plan = new Set(planPaths);
  const fixed = [...driven.slice(0, -1).filter((facts) => facts.upheld.length > 0), last];
  const stop = growth(driven, limits, plan) ?? noProgress(fixed) ?? repeated(fixed);
  if (stop !== undefined) return { continue: false, stop };
  const carried = Math.min(earlier, Math.max(0, limits.passes - 2));
  const spent = carried + history.length;
  if (spent >= limits.passes && !shrinking(fixed))
    return { continue: false, stop: { kind: 'passes', rounds: spent } };
  return { continue: true };
}

/**
 * Says in the first person what stopped the loop, as the start of a sentence.
 * @param stop The stop.
 * @returns The clause, with no full stop.
 */
function describeStop(stop: Exclude<ParkedStop, { readonly kind: 'unreviewed' }>): string {
  switch (stop.kind) {
    case 'growth': {
      const files = stop.files === 1 ? '1 file' : `${stop.files} files`;
      if (stop.rounds === 1) return `My change touches ${files} outside the plan`;
      const outside = stop.files === 0 ? '' : ` and ${files} outside the plan`;
      return `My fixes grew the change to ${stop.lines} lines${outside}`;
    }
    case 'no_progress':
      return 'My last fix brought the code back to an earlier version';
    case 'repeated':
      return 'The review found the same problems again after my fix';
    case 'passes':
      return `I ran ${stop.rounds} review rounds, as many as this workspace allows while the findings do not shrink`;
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
 * Says why the review loop stopped short of clean, for the planner that plans again and for the card when the run ends declined: a review that could not read the change says why; any other stop says what stopped it, how many findings are left, and the first of them.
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
