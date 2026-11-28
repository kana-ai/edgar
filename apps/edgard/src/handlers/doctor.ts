import type { OutputOf } from '@edgar/contracts';
import { ok } from '@edgar/core';
import type { DoctorReport } from '@edgar/doctor';
import type { Handler } from '../http/pipeline';
import { pageInMemory, positionKey } from './cursor';

/** Runs the doctor's checks on the workspace this edgard serves. */
export interface DoctorRun {
  readonly runDoctor: () => Promise<DoctorReport>;
}

/**
 * Turns the doctor's report into the wire's, within its limits, without the workspace path or the mount and variable a line is about.
 * @param report The doctor's report.
 * @returns The wire report.
 */
export function reportOf(report: DoctorReport): OutputOf<'settings'>['report'] {
  return {
    ok: report.ok,
    checks: report.checks.slice(0, 500).map((check) => ({
      name: check.name.slice(0, 200),
      status: check.status,
      detail: check.detail.slice(0, 2000),
      ...(check.fix === undefined ? {} : { fix: check.fix.slice(0, 2000) }),
      ...(check.code === undefined ? {} : { code: check.code }),
    })),
  };
}

/**
 * Builds the handler that runs the doctor's checks on the running workspace, anew on each call, and answers one page of them in report order; `ok` and `count` cover the whole report.
 * shortcut: each page runs the doctor again and keys a check by its place in the report, so a check that appears between two pages shifts the next page by one; key checks by name and subject when the report changes often between pages.
 * @param dependencies How to run the doctor.
 * @returns The handler.
 */
export function createDoctor(dependencies: DoctorRun): Handler<'doctor'> {
  return async (input) => {
    const report = reportOf(await dependencies.runDoctor());
    const keyed = report.checks.map((check, index) => ({ check, key: positionKey(index) }));
    const page = pageInMemory(keyed, (entry) => entry.key, input);
    return ok({
      ok: report.ok,
      checks: page.rows.map((entry) => entry.check),
      count: page.count,
      nextCursor: page.nextCursor,
    });
  };
}
