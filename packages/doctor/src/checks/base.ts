import type { Workspace } from '@edgar/configuration';
import { err, ok, problem, type Environment, type Problems, type Result } from '@edgar/core';
import { parseDatabaseURL, withConnection, type DatabaseURL } from '@edgar/database';
import { errors } from '../error';
import { pass, skip, warning, type Check } from '../report/check';

/** A project check that failed on its base commit in a run's verify, with the first lines it failed with there and when that was first and last seen, in UTC. */
interface BaseFailure {
  readonly project: string;
  readonly check: string;
  readonly lines: string;
  readonly first: string;
  readonly last: string;
}

/** Reads the project checks that failed on their base commit in the last 7 days, or undefined when the database has no runs yet because edgard never migrated it; replaced in tests. */
export type ReadBaseFailures = (
  url: DatabaseURL,
) => Promise<Result<readonly BaseFailure[] | undefined, Problems>>;

/** How many project checks the warning lists at most, newest first. */
const listed = 50;

/** What the warning says when a result stored before the lines were kept has none. */
const unkept = 'no lines kept';

/**
 * Each check a project's runs found failing on the base commit in the last 7 days, read from the output of each `verify` step. The runs of each live project made in the window are found first, through the index on a run's project and start, and kept apart, so the planner cannot start from the steps of every run; then each of those runs' `verify` steps, through the index on a step's run and name. A check counts when it failed there the same way or another way.
 */
const baseFailuresQuery = `
  WITH recent AS MATERIALIZED (
    SELECT runs.id, projects.name AS project
    FROM projects
    JOIN runs ON runs.project_id = projects.id AND runs.created_at >= now() - interval '7 days'
    WHERE projects.archived_at IS NULL
  ), found AS (
    SELECT recent.project, result->>'name' AS check_name, result->>'baseLines' AS lines,
      steps.finished_at AS seen
    FROM recent
    JOIN steps ON steps.run_id = recent.id AND steps.name = 'verify'
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(steps.output->'verify'->'checks') = 'array'
        THEN steps.output->'verify'->'checks' ELSE '[]'::jsonb END
    ) AS result
    WHERE steps.status = 'succeeded'
      AND steps.finished_at >= now() - interval '7 days'
      AND (result->'failsOnBase' = 'true' OR result->'failsOnBaseDifferently' = 'true')
  )
  SELECT project, check_name,
    (array_agg(lines ORDER BY seen DESC) FILTER (WHERE lines IS NOT NULL))[1] AS lines,
    to_char(min(seen) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS first_seen,
    to_char(max(seen) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS last_seen
  FROM found
  GROUP BY project, check_name
  ORDER BY max(seen) DESC, project, check_name
  LIMIT ${listed}`;

/**
 * Reads one column of a row the database answered.
 * @param row The row.
 * @param column The column.
 * @returns The column's value, or undefined when the row is no object or lacks it.
 */
export function columnOf(row: unknown, column: string): unknown {
  return typeof row === 'object' && row !== null
    ? new Map(Object.entries(row)).get(column)
    : undefined;
}

/**
 * Reads one text column of a row.
 * @param row The row.
 * @param column The column.
 * @returns The text, or undefined when the column holds no text.
 */
export function textOf(row: unknown, column: string): string | undefined {
  const value = columnOf(row, column);
  return typeof value === 'string' ? value : undefined;
}

/**
 * Reads one row of the query as a base failure.
 * @param row The row.
 * @returns The base failure, or none when a column the query always fills is missing.
 */
function failureOf(row: unknown): readonly BaseFailure[] {
  const [project, check, first, last] = ['project', 'check_name', 'first_seen', 'last_seen'].map(
    (column) => textOf(row, column),
  );
  if (project === undefined || check === undefined || first === undefined || last === undefined)
    return [];
  return [{ project, check, lines: textOf(row, 'lines') ?? unkept, first, last }];
}

/**
 * Connects once and reads the project checks that failed on their base commit in the last 7 days; a database with no steps table was never migrated, which edgard does on its first start.
 * @param url The parsed database URL.
 * @returns The base failures, undefined before the first migration, or every problem.
 */
async function readBaseFailures(
  url: DatabaseURL,
): Promise<Result<readonly BaseFailure[] | undefined, Problems>> {
  const result = await withConnection(url, async (query) => {
    const [table] = await query("SELECT to_regclass('steps') IS NOT NULL AS found");
    if (columnOf(table, 'found') !== true) return undefined;
    return (await query(baseFailuresQuery)).flatMap(failureOf);
  });
  return result.ok ? ok(result.value) : err(result.error);
}

/**
 * Warns about each project check that failed on its base commit in the last 7 days, naming the project, the check and the lines it failed with there, so whoever runs the workspace sees a check that broke once, the day it breaks, instead of inside each run; it never fails the report, and a database that cannot be read is left to the database check.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @param read Reads the base failures.
 * @returns One warning per project check, one pass, or one skip.
 */
export async function checkBaseFailures(
  workspace: Workspace | undefined,
  environment: Environment,
  read: ReadBaseFailures = readBaseFailures,
): Promise<readonly Check[]> {
  const name = 'checks on the base commit';
  if (workspace === undefined) return [skip(name, 'skipped until the workspace loads')];
  const variable = workspace.file.database.url_variable;
  const url = parseDatabaseURL(environment[variable] ?? '', variable);
  if (!url.ok) return [skip(name, 'skipped until the database URL is set')];
  const found = await read(url.value);
  if (!found.ok) return [skip(name, 'skipped until the database can be read')];
  if (found.value === undefined)
    return [skip(name, 'skipped until edgard applies the migrations, on its first start')];
  if (found.value.length === 0)
    return [pass(name, 'no project check failed on its base commit in the last 7 days')];
  return found.value.map((failure) =>
    warning(name, problem(errors, 'error_project_check_fails_on_base', { ...failure })),
  );
}
