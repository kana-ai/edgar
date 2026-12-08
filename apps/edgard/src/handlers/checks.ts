import type { OutputOf } from '@edgar/contracts';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { parseRow, read, stepRow, type Database } from '@edgar/database';
import { sql, type SqlBool } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { shown } from './folder';
import { findRun } from './record';

/** One check's result as the verify step stores it, with the first lines it fails with on the base commit when it fails there too. */
const StoredCheck = z.strictObject({
  name: z.string(),
  verdict: z.enum(['passed', 'failed', 'pending', 'unavailable']),
  exitCode: z.int().nullable(),
  failsOnBase: z.literal(true).optional(),
  failsOnBaseDifferently: z.literal(true).optional(),
  baseLines: z.string().optional(),
  advisory: z.literal(true).optional(),
  seconds: z.int().nonnegative().optional(),
});

/** What the latest `verify` step stores of Edgar's checks: the refusal that ended the stage with the end of each failed check's output and each check's result, which a refusal stored before they were kept lacks, read first so a refusal that also carries verdicts keeps it; or their verdicts, failed for a pull request a review read with the checks it failed before any fix. Only the fields read here are checked, strictly; the rest of the workflow state is dropped. */
export const VerifyOutput = z.union([
  z.object({
    refusal: z.strictObject({ code: z.string().min(1), message: z.string() }),
    outputs: z
      .array(
        z.strictObject({
          check: z.string(),
          tail: z.string(),
          seconds: z.int().nonnegative().optional(),
        }),
      )
      .default([]),
    verify: z
      .strictObject({
        verdict: z.enum(['failed', 'pending', 'unavailable']),
        checks: z.array(StoredCheck),
      })
      .optional(),
  }),
  z.object({
    verify: z.strictObject({
      verdict: z.enum(['passed', 'no_checks', 'unproved', 'failed']),
      checks: z.array(StoredCheck),
    }),
  }),
]);

const listLimit = 200;

const errorLimit = 20_000;

/** What the run page says of a failed check that fails the same way on the base commit, so it does not block the change. */
const baseNote = 'It fails the same way on the base commit, so it does not block this change.';

/** What the run page says of a failed check the project marks not required. */
const advisoryNote = 'The project marks this check advisory, so it does not block this change.';

/** The part of a step's input that holds the checks its project lists, as the workflow froze them. */
const ListedChecks = z.object({
  project: z.object({ checks: z.array(z.object({ name: z.string() })) }),
});

/**
 * Maps a refused verify stored before each check's result was kept: each failed check with the end of its output, or, when it kept none, one failed check carrying the refusal's message.
 * @param output The parsed output of the verify step.
 * @returns The checks, all failed.
 */
function keptOf(output: Extract<z.output<typeof VerifyOutput>, { refusal: unknown }>) {
  if (output.outputs.length > 0) {
    const failed = output.outputs.slice(0, listLimit).map((kept, index) => ({
      id: `failed-${index + 1}`,
      name: kept.check.slice(0, 200),
      durationSeconds: kept.seconds ?? 0,
      error: shown(kept.tail, errorLimit).text,
    }));
    return { failed, passed: [] };
  }
  const error = shown(output.refusal.message, errorLimit).text;
  return { failed: [{ id: 'verify', name: 'verify', durationSeconds: 0, error }], passed: [] };
}

/**
 * What the run page says under a check: why a failure does not block the change, with the lines a check failing on the base commit too fails with there, or, for a verify a refusal ended, the end of the failed check's output or the refusal's message.
 * @param check The stored check.
 * @param output The parsed output of the verify step.
 * @returns The text, or undefined for none.
 */
function errorOf(
  check: z.output<typeof StoredCheck>,
  output: z.output<typeof VerifyOutput>,
): string | undefined {
  if (check.failsOnBase === true)
    return check.baseLines === undefined
      ? baseNote
      : `${baseNote} There it prints ${check.baseLines}.`;
  if (check.advisory === true) return advisoryNote;
  if (!('refusal' in output) || check.verdict === 'passed') return undefined;
  const kept = output.outputs.find((each) => each.check === check.name);
  return shown(kept?.tail ?? output.refusal.message, errorLimit).text;
}

/**
 * Maps the stored verify output to the route: a check that did not pass is failed, one that fails the same way on the base commit says so, and a check stored before durations were kept shows 0 seconds; a refused verify shows the end of each failed check's output, or the refusal's message.
 * @param output The parsed output of the verify step.
 * @returns The checks, failed first.
 */
function verdictsOf(output: z.output<typeof VerifyOutput>): OutputOf<'runsChecks'> {
  if ('refusal' in output && output.verify === undefined) return keptOf(output);
  const rows = (output.verify?.checks ?? []).map((check, index) => {
    const error = errorOf(check, output);
    return {
      passed: check.verdict === 'passed',
      row: {
        id: String(index + 1),
        name: check.name.slice(0, 200),
        durationSeconds: check.seconds ?? 0,
        ...(error === undefined ? {} : { error }),
      },
    };
  });
  return {
    failed: rows
      .filter((check) => !check.passed)
      .slice(0, listLimit)
      .map((check) => check.row),
    passed: rows
      .filter((check) => check.passed)
      .slice(0, listLimit)
      .map((check) => check.row),
  };
}

/**
 * Maps a run's checks to the route: each verdict the verify step stored, each check the project lists with no result as not run, also when none of them covered the change, and `listed: false` when the project lists none, or, before the run read its project, when its verify ran none.
 * @param output The parsed output of the verify step, undefined before the run verified.
 * @param listed The names of the checks the run's project lists, undefined before the run read its project.
 * @returns The checks, failed first.
 */
export function checksOf(
  output: z.output<typeof VerifyOutput> | undefined,
  listed?: readonly string[],
): OutputOf<'runsChecks'> {
  const ran = output === undefined ? { failed: [], passed: [] } : verdictsOf(output);
  const unset = listed === undefined && output?.verify?.verdict === 'no_checks';
  if (unset || listed?.length === 0) return { ...ran, listed: false };
  const seen = new Set([...ran.failed, ...ran.passed].map((check) => check.name));
  const notRun = (listed ?? [])
    .map((name, index) => ({ id: `listed-${index + 1}`, name: name.slice(0, 200) }))
    .filter((check) => !seen.has(check.name))
    .slice(0, listLimit);
  return notRun.length === 0 ? ran : { ...ran, notRun };
}

/**
 * Reads the names of the checks a run's project lists, from the latest step whose input carries the project the workflow froze.
 * @param database The typed database.
 * @param runId The run.
 * @returns The names, undefined before the run read its project, or the problem.
 */
async function listedChecks(
  database: Database,
  runId: string,
): Promise<Result<readonly string[] | undefined, Problem>> {
  const found = await read(database, (reader) =>
    reader
      .selectFrom('steps')
      .select('input')
      .where('run_id', '=', runId)
      .where(sql<SqlBool>`input -> 'project' -> 'checks' IS NOT NULL`)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!found.ok) return found;
  const parsed = ListedChecks.safeParse(found.value?.input);
  return ok(parsed.success ? parsed.data.project.checks.map((check) => check.name) : undefined);
}

/**
 * Reads the output of a run's latest `verify` step.
 * @param database The typed database.
 * @param runId The run.
 * @returns The parsed output, undefined before the run verified, or the problem.
 */
async function verifyOutput(
  database: Database,
  runId: string,
): Promise<Result<z.output<typeof VerifyOutput> | undefined, Problem>> {
  const found = await read(database, (reader) =>
    reader
      .selectFrom('steps')
      .selectAll()
      .where('run_id', '=', runId)
      .where('name', '=', 'verify')
      .where('output', 'is not', null)
      .orderBy('seq', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!found.ok) return found;
  if (found.value === undefined) return ok(undefined);
  const step = parseRow(stepRow, 'steps', found.value.id, found.value);
  if (!step.ok) return step;
  const parsed = VerifyOutput.safeParse(step.value.output);
  return parsed.success
    ? ok(parsed.data)
    : err(problem(errors, 'error_step_output_invalid', { run: runId, step: 'verify' }));
}

/**
 * Builds the handler that reads a run's checks: what the verify step found, and the project's checks it has no result for.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsChecks(dependencies: {
  readonly database: Database;
}): Handler<'runsChecks'> {
  const { database } = dependencies;
  return async (input, context) => {
    const found = await findRun(database, context.scope, input.runId);
    if (!found.ok) return found;
    const output = await verifyOutput(database, input.runId);
    if (!output.ok) return output;
    const listed = await listedChecks(database, input.runId);
    if (!listed.ok) return listed;
    return ok(checksOf(output.value, listed.value));
  };
}
