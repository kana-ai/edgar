import type { Workspace } from '@edgar/configuration';
import { err, ok, problem, type Environment, type Problems, type Result } from '@edgar/core';
import {
  parseDatabaseURL,
  validateDatabase,
  withConnection,
  type DatabaseInfo,
  type DatabaseURL,
} from '@edgar/database';
import { errors } from '../error';
import { failures, pass, skip, type Check } from '../report/check';

/** Connects and reads what the database offers; replaced in tests. */
export type InspectDatabase = (url: DatabaseURL) => Promise<Result<DatabaseInfo, Problems>>;

/**
 * Connects to the database and validates it.
 * @param url The parsed database URL.
 * @returns What the database offers, or every problem.
 */
async function inspectDatabase(url: DatabaseURL): Promise<Result<DatabaseInfo, Problems>> {
  const result = await withConnection(url, validateDatabase);
  return result.ok ? result.value : err(result.error);
}

/**
 * Checks the workspace's database: its URL, the server version and the extensions.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @param inspect Connects and reads the database.
 * @returns The database check.
 */
export async function checkDatabase(
  workspace: Workspace | undefined,
  environment: Environment,
  inspect: InspectDatabase = inspectDatabase,
): Promise<readonly Check[]> {
  if (workspace === undefined) return [skip('database', 'skipped until the workspace loads')];
  const variable = workspace.file.database.url_variable;
  const value = environment[variable];
  if (value === undefined || value === '') {
    return failures('database', [problem(errors, 'error_database_url_unset', { variable })]);
  }
  const url = parseDatabaseURL(value, variable);
  if (!url.ok) return failures('database', url.error);
  const info = await inspect(url.value);
  if (!info.ok) return failures('database', info.error);
  const extensions = info.value.extensions
    .map(
      (extension) =>
        `${extension.name} ${extension.version}${extension.installed ? '' : ' (available)'}`,
    )
    .join(', ');
  return [pass('database', `Postgres ${info.value.majorVersion}; ${extensions}`)];
}

/** The two URLs a workspace's database is reached with: the owner's, which only migrates, and the application role's, which every other connection uses so its grants apply. */
export interface DatabaseURLs {
  readonly owner: DatabaseURL;
  readonly application: DatabaseURL;
}

/**
 * Names the role a database URL signs in as.
 * @param url The URL.
 * @returns The user name, or an empty text.
 */
function roleOf(url: string): string {
  return URL.parse(url)?.username ?? '';
}

/**
 * Reads the owner and application database URLs; a missing application URL, or one that signs in as the owner, is refused, so the server never runs with the owner's rights.
 * @param workspace The loaded workspace.
 * @param environment The workspace's variables.
 * @returns Both URLs, or why they cannot be used.
 */
export function databaseURLs(
  workspace: Workspace,
  environment: Environment,
): Result<DatabaseURLs, Problems> {
  const { url_variable: ownerVariable, application_url_variable: variable } =
    workspace.file.database;
  const owner = parseDatabaseURL(environment[ownerVariable] ?? '', ownerVariable);
  if (!owner.ok) return owner;
  const value = environment[variable];
  if (value === undefined || value === '')
    return err([problem(errors, 'error_database_application_url_unset', { variable })]);
  const application = parseDatabaseURL(value, variable);
  if (!application.ok) return application;
  if (roleOf(application.value) === roleOf(owner.value))
    return err([
      problem(errors, 'error_database_application_url_owner', { variable, owner: ownerVariable }),
    ]);
  return ok({ owner: owner.value, application: application.value });
}

/**
 * Checks that the server reaches the database with a role of its own, never the owner's.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @returns The application database check.
 */
export function checkApplicationDatabase(
  workspace: Workspace | undefined,
  environment: Environment,
): readonly Check[] {
  const name = 'application database';
  if (workspace === undefined) return [skip(name, 'skipped until the workspace loads')];
  const urls = databaseURLs(workspace, environment);
  return urls.ok
    ? [pass(name, 'the server signs in with its own role, not the owner')]
    : failures(name, urls.error);
}

/**
 * Says whether the row of a `to_regclass` lookup, selected as `found`, found its table, which edgard creates on its first start.
 * @param row The row.
 * @returns Whether the table exists.
 */
export function tableFound(row: unknown): boolean {
  return typeof row === 'object' && row !== null && 'found' in row && row.found === true;
}
