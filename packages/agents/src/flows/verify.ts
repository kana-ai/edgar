import { problem, type CheckVerdict, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

/** One check from the project file: a name and the command it runs. */
export interface ProjectCheck {
  readonly name: string;
  readonly run: string;
}

/** How a check's command ended, with the redacted end of its output when it failed; a null exit code means it gave none. */
export interface CheckExit {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly output?: string;
}

/** Runs one check in a session unit; the engine provides it. */
export type RunCheck = (
  check: ProjectCheck,
  signal: AbortSignal,
) => Promise<Result<CheckExit, Problem>>;

/** One check's verdict, its exit code, the end of its output when it failed, and the port's problem when it could not run. */
export interface CheckOutcome {
  readonly name: string;
  readonly verdict: CheckVerdict;
  readonly exitCode: number | null;
  readonly problem: Problem | undefined;
  readonly output?: string;
}

/** The verdict of every check together; `no_checks` is not `passed`, and the caller decides what it means. */
export interface VerifyOutcome {
  readonly verdict: CheckVerdict | 'no_checks';
  readonly checks: readonly CheckOutcome[];
}

const rank = { failed: 3, unavailable: 2, pending: 1, passed: 0 } satisfies Record<
  CheckVerdict,
  number
>;

/**
 * Reads a check's verdict from how its command ended; a timeout or a missing exit code is unavailable.
 * @param exit How the command ended.
 * @returns The verdict.
 */
function verdictOf(exit: CheckExit): CheckVerdict {
  if (exit.timedOut || exit.exitCode === null) return 'unavailable';
  return exit.exitCode === 0 ? 'passed' : 'failed';
}

/**
 * Whether a check could not start because its program is missing: exit code 127, or a shell line saying the check's own program was not found.
 * @param check The check.
 * @param exit How the command ended.
 * @returns True when the command is missing.
 */
function commandMissing(check: ProjectCheck, exit: CheckExit): boolean {
  if (exit.exitCode === 127) return true;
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
  if (exit.value.exitCode !== 0 && !exit.value.timedOut && commandMissing(check, exit.value)) {
    const missing = problem(errors, 'error_check_command_missing', { check: check.name });
    return { ...base, verdict: 'unavailable', exitCode: exit.value.exitCode, problem: missing };
  }
  const verdict = verdictOf(exit.value);
  const output = verdict === 'failed' ? exit.value.output : undefined;
  return {
    ...base,
    verdict,
    exitCode: exit.value.exitCode,
    ...(output === undefined ? {} : { output }),
  };
}

/**
 * Runs the project's checks one after the other; the whole passes only when every check passed.
 * @param checks The project's checks.
 * @param runCheck Runs one check in a session unit.
 * @param signal Aborts the run; checks not started by then are pending.
 * @returns Each check's outcome and the worst verdict, or `no_checks` when there were none.
 */
export async function runChecks(
  checks: readonly ProjectCheck[],
  runCheck: RunCheck,
  signal: AbortSignal,
): Promise<VerifyOutcome> {
  if (checks.length === 0) return { verdict: 'no_checks', checks: [] };
  const outcomes: CheckOutcome[] = [];
  for (const check of checks) outcomes.push(await runOne(check, runCheck, signal));
  const verdict = outcomes.reduce<CheckVerdict>(
    (worst, outcome) => (rank[outcome.verdict] > rank[worst] ? outcome.verdict : worst),
    'passed',
  );
  return { verdict, checks: outcomes };
}
