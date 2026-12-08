import { problem, protectedPaths, type CheckVerdict, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

/** One check from the project file: a name, the command it runs, and, when set, whether a failure blocks the change, how many seconds it may run, the path globs it watches and the repository folder it runs in. */
export interface ProjectCheck {
  readonly name: string;
  readonly run: string;
  readonly required?: boolean | undefined;
  readonly timeoutSeconds?: number | undefined;
  readonly paths?: readonly string[] | undefined;
  readonly cwd?: string | undefined;
}

/** How a check's command ended, with the redacted end of its output when it failed and how many whole seconds it ran; a null exit code means it gave none. */
export interface CheckExit {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly output?: string;
  readonly seconds?: number;
}

/** Runs one check in a session unit; the engine provides it. */
export type RunCheck = (
  check: ProjectCheck,
  signal: AbortSignal,
) => Promise<Result<CheckExit, Problem>>;

/** The verdict of one of Edgar's own checks, which always runs its command, so it is never skipped. */
type OwnVerdict = Exclude<CheckVerdict, 'skipped'>;

/** One check's verdict, its exit code, the end of its output when it failed, how long it ran, the port's problem when it could not run, and how its run on the base commit ended: the same failure, a pass, or another failure with the end of its output there, with the first lines that fail there quoted for either failure. */
export interface CheckOutcome {
  readonly name: string;
  readonly verdict: OwnVerdict;
  readonly exitCode: number | null;
  readonly problem: Problem | undefined;
  readonly output?: string;
  readonly seconds?: number | undefined;
  readonly failsOnBase?: true | undefined;
  readonly passesOnBase?: true | undefined;
  readonly baseOutput?: string | undefined;
  readonly baseLines?: string | undefined;
  readonly advisory?: true | undefined;
}

/** How a pull request and the verifier's prompt name a failed check whose project marks it not required. */
export const advisoryText = 'advisory, so it does not block the change';

/** How a pull request and the verifier's prompt name a check that was already failing on the base commit. */
export const failsOnBaseText = 'fails the same way on the base commit';

/** How the verifier's and the reviewer's prompts name a check that fails on the base commit another way, so the environment it runs in is broken. */
export const failsOnBaseDifferentlyText =
  'fails on the base commit too, another way, so the environment the checks run in is broken';

/** The verdict of every check together; `no_checks` (none was due) and `unproved` (checks ran and none proved the change, as `proves` says) are not `passed`, and the caller decides what each means. */
export interface VerifyOutcome {
  readonly verdict: OwnVerdict | 'no_checks' | 'unproved';
  readonly checks: readonly CheckOutcome[];
}

/** A check as proof reads it: how it ended on the change, and whether it is only advisory or already failing on the base commit. */
export type ProofCheck = Pick<CheckOutcome, 'verdict' | 'advisory' | 'failsOnBase'>;

/**
 * Tells whether checks prove a change, the one rule Edgar's checks and the forge's both follow: at least one check ran on the change and passed, and it is neither advisory nor failing on the base commit.
 * @param checks The checks.
 * @returns True when one of them proves the change.
 */
export function proves(checks: readonly ProofCheck[]): boolean {
  return checks.some(
    (check) => check.verdict === 'passed' && check.advisory !== true && check.failsOnBase !== true,
  );
}

/**
 * Tells whether a check could not start because the host lacks the program it runs: a fault of the host, which no change to the code fixes, so it neither fails nor proves the change.
 * shortcut: the run says so only through the check's verdict and its draft pull request; tell an admin directly once runs have an admin notice.
 * @param check The check's outcome.
 * @returns True for a missing program.
 */
export function hostFault(check: Pick<CheckOutcome, 'problem'>): boolean {
  return check.problem?.code === 'error_check_command_missing';
}

const rank = { failed: 3, unavailable: 2, pending: 1, passed: 0 } satisfies Record<
  OwnVerdict,
  number
>;

/**
 * Reads a check's verdict from how its command ended; a timeout or a missing exit code is unavailable.
 * @param exit How the command ended.
 * @returns The verdict.
 */
function verdictOf(exit: CheckExit): OwnVerdict {
  if (exit.timedOut || exit.exitCode === null) return 'unavailable';
  return exit.exitCode === 0 ? 'passed' : 'failed';
}

/**
 * Whether a check could not start because its program is missing or cannot be executed: exit code 127 or 126, or a shell line saying the check's own program was not found.
 * @param check The check.
 * @param exit How the command ended.
 * @returns True when the check could not start.
 */
function commandMissing(check: ProjectCheck, exit: CheckExit): boolean {
  if (exit.exitCode === 127 || exit.exitCode === 126) return true;
  const program = check.run.trim().split(/\s+/)[0] ?? '';
  if (program === '' || exit.output === undefined) return false;
  const escaped = program.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const said = new RegExp(
    `(^|\\s)['‘]?${escaped}['’]?: (command not found|not found|No such file or directory)`,
    'm',
  );
  return said.test(exit.output);
}

/**
 * Runs one check through the port, or marks it pending when the run was aborted first.
 * @param check The check.
 * @param runCheck The port.
 * @param signal Aborts the run.
 * @returns The check's outcome.
 */
async function runOne(
  check: ProjectCheck,
  runCheck: RunCheck,
  signal: AbortSignal,
): Promise<CheckOutcome> {
  const base = { name: check.name, exitCode: null, problem: undefined };
  if (signal.aborted) return { ...base, verdict: 'pending' };
  const exit = await runCheck(check, signal);
  if (!exit.ok) return { ...base, verdict: 'unavailable', problem: exit.error };
  const { exitCode, seconds } = exit.value;
  const timed = seconds === undefined ? {} : { seconds };
  if (exitCode !== 0 && !exit.value.timedOut && commandMissing(check, exit.value)) {
    const missing = problem(errors, 'error_check_command_missing', { check: check.name });
    return { ...base, verdict: 'unavailable', exitCode, problem: missing, ...timed };
  }
  const verdict = verdictOf(exit.value);
  const output = verdict === 'failed' ? exit.value.output : undefined;
  return {
    ...base,
    verdict,
    exitCode,
    ...(output === undefined ? {} : { output }),
    ...timed,
    ...(check.required === false && verdict !== 'passed' ? { advisory: true } : {}),
  };
}

/**
 * Keeps the checks that apply to a change: those with no path globs, and those whose globs match a changed path.
 * @param checks The project's checks.
 * @param root The checkout's folder.
 * @param changed The paths the change touches, relative to the checkout.
 * @returns The checks to run, in order.
 */
export function dueChecks(
  checks: readonly ProjectCheck[],
  root: string,
  changed: readonly string[],
): readonly ProjectCheck[] {
  return checks.filter(
    (check) =>
      check.paths === undefined ||
      check.paths.length === 0 ||
      protectedPaths(root, check.paths, changed).length > 0,
  );
}

/** Waits before a check runs again, or less when the signal fires first. */
export type Pause = (milliseconds: number, signal: AbortSignal) => Promise<void>;

/** How long a check that failed on the network waits before its one more run: two minutes, as earlier versions waited. */
const transientPauseMilliseconds = 120_000;

/** What a check's output says when the network, not the change, failed it: a name that did not resolve, a connection dropped or refused, a handshake that timed out, or a gateway or registry that answered 502, 503 or 504. */
const networkFailure =
  /Could not resolve host|Temporary failure in name resolution|getaddrinfo (?:ENOTFOUND|EAI_AGAIN)|\bE(?:CONNRESET|CONNREFUSED|TIMEDOUT|AI_AGAIN)\b|Connection reset by peer|TLS handshake timeout|socket hang up|\b50[234] (?:Bad Gateway|Service Unavailable|Gateway Time-?out)\b/i;

/**
 * Waits the given time, or until the signal fires.
 * @param milliseconds How long.
 * @param signal Ends the wait early.
 * @returns Once the time passed or the signal fired.
 */
function pauseFor(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Whether a check's outcome may be the network's fault, or a busy pool's, rather than the change's.
 * @param outcome The check's outcome.
 * @returns True when one more run is worth it.
 */
function transient(outcome: CheckOutcome): boolean {
  if (outcome.problem?.code === 'error_check_busy') return true;
  return outcome.verdict === 'failed' && networkFailure.test(outcome.output ?? '');
}

/**
 * Runs one check, and once more after a pause when it failed on the network or found the pool busy; the second outcome is the check's.
 * @param check The check.
 * @param runCheck The port.
 * @param signal Aborts the run.
 * @param pause Waits before the second run.
 * @returns The check's outcome.
 */
async function runSteady(
  check: ProjectCheck,
  runCheck: RunCheck,
  signal: AbortSignal,
  pause: Pause,
): Promise<CheckOutcome> {
  const first = await runOne(check, runCheck, signal);
  if (!transient(first) || signal.aborted) return first;
  await pause(transientPauseMilliseconds, signal);
  return signal.aborted ? first : runOne(check, runCheck, signal);
}

/**
 * Runs the project's checks one after the other; the whole passes only when every check passed and one proves the change, and a check that failed on the network runs once more two minutes later.
 * @param checks The project's checks.
 * @param runCheck Runs one check in a session unit.
 * @param signal Aborts the run; checks not started by then are pending.
 * @param pause Waits before a check runs again; tests pass one that does not wait.
 * @returns Each check's outcome and the worst verdict, `unproved` when nothing failed and no check proves the change, or `no_checks` when there were none.
 */
export async function runChecks(
  checks: readonly ProjectCheck[],
  runCheck: RunCheck,
  signal: AbortSignal,
  pause: Pause = pauseFor,
): Promise<VerifyOutcome> {
  if (checks.length === 0) return { verdict: 'no_checks', checks: [] };
  const outcomes: CheckOutcome[] = [];
  for (const check of checks) outcomes.push(await runSteady(check, runCheck, signal, pause));
  return { verdict: worstOf(outcomes), checks: outcomes };
}

/**
 * The worst verdict of the outcomes; a check already failing on the base commit, an advisory one, or one the host lacks the program of counts as passed, and a whole that passed with no check proving the change, as `proves` says, or with a check the host could not start, is unproved: the run goes on and keeps its work, and its pull request is a draft unless the forge's CI proves the change.
 * @param outcomes The checks' outcomes.
 * @returns The verdict.
 */
function worstOf(outcomes: readonly CheckOutcome[]): OwnVerdict | 'unproved' {
  const worst = outcomes.reduce<OwnVerdict>((worst, outcome) => {
    const verdict =
      outcome.failsOnBase === true || outcome.advisory === true || hostFault(outcome)
        ? 'passed'
        : outcome.verdict;
    return rank[verdict] > rank[worst] ? verdict : worst;
  }, 'passed');
  return worst === 'passed' && (!proves(outcomes) || outcomes.some(hostFault)) ? 'unproved' : worst;
}

/** How many lines of a check's output on the base commit are quoted. */
const quotedLines = 3;

/** What makes a line of a check's output say an error or a failure. */
const failingLine = /error|fail/i;

/**
 * Quotes the first lines of an output that say an error or a failure, or its first lines when none do, as one line of code.
 * @param output The end of the check's output on the base commit.
 * @returns The quote.
 */
function firstLines(output: string): string {
  const lines = output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const failing = lines.filter((line) => failingLine.test(line));
  const quoted = (failing.length > 0 ? failing : lines).slice(0, quotedLines).join(' / ');
  return quoted === '' ? 'no output' : `\`${quoted.replaceAll('`', "'").slice(0, 300)}\``;
}

/** The values that change between two runs of the same code, each with the placeholder it is read as: a timestamp, a clock time with its seconds, a duration with its unit, such as `12ms`, `3.2 s` or `1m30s`, and a hex id of 8 characters or more; every other number is kept, so a count of failures still tells two runs apart. */
const volatile: readonly (readonly [RegExp, string])[] = [
  [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<time>'],
  [/\b\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '<time>'],
  [
    /\b(?:\d+(?:\.\d+)?\s?(?:ns|µs|us|ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?))+\b/gi,
    '<duration>',
  ],
  [/\b[0-9a-f]{8,}\b/gi, '<id>'],
];

/**
 * The failure signature of an output: each line that says an error or a failure, trimmed, with the values that change between two runs of the same code, such as a duration, read as one, so a time does not tell two runs apart while a count does.
 * @param output The end of a check's output.
 * @returns The lines.
 */
function signature(output: string): ReadonlySet<string> {
  return new Set(
    output
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => failingLine.test(line))
      .map((line) =>
        volatile.reduce(
          (read, [pattern, placeholder]) => read.replaceAll(pattern, placeholder),
          line,
        ),
      ),
  );
}

/** How a check's failure on the base commit compares with its failure on the change: the same, the same with more failing lines on the change, or another failure. */
type BaseComparison = 'same' | 'added' | 'other';

/**
 * Writes every run of digits in a signature line as `#`, so a line whose count moved still matches; used only to tell whether a base line is still there on the change and whether a change line is new, never to call two failures the same.
 * @param line The signature line.
 * @returns The line with its numbers collapsed.
 */
function countless(line: string): string {
  return line.replaceAll(/\d+/g, '#');
}

/**
 * Compares how a check failed on the change and on the base commit. It is the same failure with the same exit code, and the same output or a signature on the change whose every line the base's holds exactly. The change added failures when every base line is still there on the change, exactly or with only its numbers moved, such as a count of failed tests, and the change has a new line, one that matches no base line even with its numbers set aside. Anything else is another failure, such as a change whose output says no error or failure, a base line the change does not show at all, or lines that differ only in their numbers, such as a port, which may be noise between runs.
 * shortcut: only the redacted end of each output is read, with the checkout's folder written as `.` by the port, so a new failure above the kept end of a long output goes unseen, and a value that changes between runs other than a duration, a clock time, a timestamp or a long hex id, such as a port or a temporary path, tells two runs apart, which reads as another failure; add it to `volatile` when a check's output holds another such value.
 * @param change How the check ended on the change.
 * @param base How it ended on the base commit.
 * @returns How the two compare.
 */
function compared(
  change: { readonly exitCode: number | null; readonly output: string },
  base: { readonly exitCode: number | null; readonly output: string },
): BaseComparison {
  if (change.exitCode === base.exitCode && change.output === base.output) return 'same';
  const changed = signature(change.output);
  const known = signature(base.output);
  if (changed.size === 0) return 'other';
  const extra = !changed.isSubsetOf(known);
  if (change.exitCode === base.exitCode && !extra) return 'same';
  const loose = new Set([...changed].map(countless));
  const looseKnown = new Set([...known].map(countless));
  const kept = [...looseKnown].every((line) => loose.has(line));
  const fresh = [...loose].some((line) => !looseKnown.has(line));
  return known.size > 0 && kept && fresh ? 'added' : 'other';
}

/**
 * Runs one failed check on the base commit and marks how it ended there: the same failure, a pass, or another failing exit, with the end of its output there; a change that only adds failing lines to a failure already there stays the change's own failure, unmarked; a failure there keeps its first failing lines quoted, and a run on the base that could not finish leaves the check as it was.
 * @param outcome The check's outcome on the change.
 * @param check The check.
 * @param runOnBase Runs a check on the base commit.
 * @param signal Aborts the run.
 * @returns The outcome, marked with how the check ended on the base commit.
 */
async function againstBaseOne(
  outcome: CheckOutcome,
  check: ProjectCheck | undefined,
  runOnBase: RunCheck,
  signal: AbortSignal,
): Promise<CheckOutcome> {
  if (
    outcome.verdict !== 'failed' ||
    outcome.advisory === true ||
    check === undefined ||
    signal.aborted
  )
    return outcome;
  const exit = await runOnBase(check, signal);
  if (!exit.ok || exit.value.timedOut || exit.value.exitCode === null) return outcome;
  const { exitCode, output = '' } = exit.value;
  if (exitCode === 0) return { ...outcome, passesOnBase: true };
  const baseLines = firstLines(output);
  const change = { exitCode: outcome.exitCode, output: outcome.output ?? '' };
  const comparison = compared(change, { exitCode, output });
  switch (comparison) {
    case 'same':
      return { ...outcome, failsOnBase: true, baseLines };
    case 'added':
      return { ...outcome, baseLines };
    case 'other':
      return { ...outcome, baseOutput: output, baseLines };
    default:
      comparison satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Re-runs each failed check on the base commit once, so a check that was already failing there the same way, by the lines that fail, no longer counts against the change, and one that fails there another way shows the check environment is broken; a check that passed on the base earlier in the run is not run there again.
 * @param outcome The checks' outcome on the change.
 * @param checks The project's checks.
 * @param runOnBase Runs a check on the base commit as it is.
 * @param passed The checks that passed on the base commit earlier in the run.
 * @param signal Aborts the runs.
 * @returns The outcome with those checks marked and the verdict read again.
 */
export async function againstBase(
  outcome: VerifyOutcome,
  checks: readonly ProjectCheck[],
  runOnBase: RunCheck,
  passed: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<VerifyOutcome> {
  if (outcome.checks.length === 0) return outcome;
  const marked: CheckOutcome[] = [];
  for (const each of outcome.checks) {
    const check = passed.has(each.name)
      ? undefined
      : checks.find((candidate) => candidate.name === each.name);
    marked.push(await againstBaseOne(each, check, runOnBase, signal));
  }
  return { verdict: worstOf(marked), checks: marked };
}

/**
 * Names a verify whose every blocking failure also fails on the base commit, though not with the same output, so the environment the checks run in is broken rather than the change.
 * @param checks The checks' outcomes after their runs on the base commit.
 * @returns `error_checks_environment` with the checks and the first failing lines on the base, or undefined when a failure is the change's own.
 */
export function brokenEnvironment(checks: readonly CheckOutcome[]): Problem | undefined {
  const blocking = checks.filter(
    (check) => check.verdict !== 'passed' && check.failsOnBase !== true && check.advisory !== true,
  );
  const first = blocking[0];
  if (first?.baseOutput === undefined || blocking.some((check) => check.baseOutput === undefined))
    return undefined;
  return problem(errors, 'error_checks_environment', {
    checks: blocking.map((check) => check.name).join(', '),
    lines: firstLines(first.baseOutput),
  });
}
