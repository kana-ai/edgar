import type { Problem, Problems } from '@edgar/core';

/** The outcome of one check; a warning never fails the report. */
export type CheckStatus = 'pass' | 'fail' | 'skip' | 'warn';

/** One line of the doctor's report. */
export interface Check {
  readonly name: string;
  readonly status: CheckStatus;
  readonly detail: string;
  readonly fix?: string;
  readonly code?: Problem['code'];
  /** The mount id of the extension the check is about, when it is about one. */
  readonly mount?: string;
  /** The variable the check is about, by the name it is read under, when it is about one. */
  readonly variable?: string;
}

/** Every check run against a workspace, and whether all of them passed. */
export interface DoctorReport {
  readonly root: string;
  readonly ok: boolean;
  readonly checks: readonly Check[];
}

/**
 * Builds a passing check.
 * @param name The check's name.
 * @param detail What it found.
 * @returns The check.
 */
export function pass(name: string, detail: string): Check {
  return { name, status: 'pass', detail };
}

/**
 * Builds a skipped check.
 * @param name The check's name.
 * @param detail Why it did not run.
 * @returns The check.
 */
export function skip(name: string, detail: string): Check {
  return { name, status: 'skip', detail };
}

/**
 * Builds one failing check per problem.
 * @param name The check's name.
 * @param problems What went wrong.
 * @returns The failing checks.
 */
export function failures(name: string, problems: Problems): readonly Check[] {
  return problems.map((problem) => ({
    name,
    status: 'fail',
    detail: problem.message,
    fix: problem.fix,
    code: problem.code,
  }));
}

/**
 * Builds a warning check.
 * @param name The check's name.
 * @param problem What deserves a look.
 * @returns The check.
 */
export function warning(name: string, problem: Problem): Check {
  return { name, status: 'warn', detail: problem.message, fix: problem.fix, code: problem.code };
}

/**
 * Collects checks into a report.
 * @param root The workspace root.
 * @param checks Every check run.
 * @returns The report, ok when nothing failed.
 */
export function report(root: string, checks: readonly Check[]): DoctorReport {
  return { root, ok: checks.every((check) => check.status !== 'fail'), checks };
}
