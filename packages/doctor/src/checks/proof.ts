import type { Workspace } from '@edgar/configuration';
import { err, ok, problem, type Environment, type Problems, type Result } from '@edgar/core';
import { parseDatabaseURL, withConnection, type DatabaseURL } from '@edgar/database';
import { errors } from '../error';
import { pass, skip, warning, type Check } from '../report/check';
import { columnOf, textOf } from './base';

/** A project whose recent runs that reached verify mostly proved nothing: how many were read, and how many of those had no check run or only checks that prove nothing. */
interface Unproved {
  readonly project: string;
  readonly runs: number;
  readonly unproved: number;
}

/** Reads the projects whose recent verified runs mostly proved nothing, or undefined when the database has no runs yet because edgard never migrated it; replaced in tests. */
export type ReadUnproved = (
  url: DatabaseURL,
) => Promise<Result<readonly Unproved[] | undefined, Problems>>;

/** How many of a project's newest runs that reached verify are read. */
const window = 20;

/**
 * The live projects more than half of whose last runs that reached verify stored `no_checks` or `unproved` in their last finished `verify` step. Each project's newest runs with a finished `verify` step are found through the index on a run's project and start, then each run's last `verify` step through the index on a step's run and name.
 */
const unprovedQuery = `
  WITH recent AS MATERIALIZED (
    SELECT projects.name AS project, last.verdict
    FROM projects
    CROSS JOIN LATERAL (
      SELECT runs.id FROM runs
      WHERE runs.project_id = projects.id
        AND EXISTS (
          SELECT 1 FROM steps
          WHERE steps.run_id = runs.id AND steps.name = 'verify' AND steps.status = 'succeeded'
        )
      ORDER BY runs.created_at DESC
      LIMIT ${window}
    ) AS verified
    CROSS JOIN LATERAL (
      SELECT steps.output->'verify'->>'verdict' AS verdict FROM steps
      WHERE steps.run_id = verified.id AND steps.name = 'verify' AND steps.status = 'succeeded'
      ORDER BY steps.finished_at DESC NULLS LAST
      LIMIT 1
    ) AS last
    WHERE projects.archived_at IS NULL
  )
  SELECT project, count(*)::int AS runs,
    (count(*) FILTER (WHERE verdict IN ('no_checks', 'unproved')))::int AS unproved
  FROM recent
  GROUP BY project
  HAVING count(*) FILTER (WHERE verdict IN ('no_checks', 'unproved')) * 2 > count(*)
  ORDER BY project`;

/**
 * Reads one row of the query.
 * @param row The row.
 * @returns The project, or none when a column the query always fills is missing.
 */
function unprovedOf(row: unknown): readonly Unproved[] {
  const project = textOf(row, 'project');
  const runs = columnOf(row, 'runs');
  const unproved = columnOf(row, 'unproved');
  if (project === undefined || typeof runs !== 'number' || typeof unproved !== 'number') return [];
  return [{ project, runs, unproved }];
}

/**
 * Connects once and reads the projects whose recent verified runs mostly proved nothing; a database with no steps table was never migrated, which edgard does on its first start.
 * @param url The parsed database URL.
 * @returns The projects, undefined before the first migration, or every problem.
 */
async function readUnproved(
  url: DatabaseURL,
): Promise<Result<readonly Unproved[] | undefined, Problems>> {
  const result = await withConnection(url, async (query) => {
    const [table] = await query("SELECT to_regclass('steps') IS NOT NULL AS found");
    if (columnOf(table, 'found') !== true) return undefined;
    return (await query(unprovedQuery)).flatMap(unprovedOf);
  });
  return result.ok ? ok(result.value) : err(result.error);
}

/**
 * Warns about each project more than half of whose last 20 runs that reached verify had no check run or only checks that prove nothing, so whoever runs the workspace sees a project EDGAR's checks do not prove; it never fails the report, and a database that cannot be read is left to the database check.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @param read Reads the projects.
 * @returns One warning per project, one pass, or one skip.
 */
export async function checkUnproved(
  workspace: Workspace | undefined,
  environment: Environment,
  read: ReadUnproved = readUnproved,
): Promise<readonly Check[]> {
  const name = 'runs proved by checks';
  if (workspace === undefined) return [skip(name, 'skipped until the workspace loads')];
  const variable = workspace.file.database.url_variable;
  const url = parseDatabaseURL(environment[variable] ?? '', variable);
  if (!url.ok) return [skip(name, 'skipped until the database URL is set')];
  const found = await read(url.value);
  if (!found.ok) return [skip(name, 'skipped until the database can be read')];
  if (found.value === undefined)
    return [skip(name, 'skipped until edgard applies the migrations, on its first start')];
  if (found.value.length === 0)
    return [pass(name, `no project's last ${window} verified runs were mostly unproved`)];
  return found.value.map((entry) =>
    warning(name, problem(errors, 'error_project_mostly_unproved', { ...entry })),
  );
}
