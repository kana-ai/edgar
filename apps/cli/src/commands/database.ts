import { loadWorkspace, readWorkspaceEnvironment } from '@edgar/configuration';
import { err, ok, type Environment, type Problems, type Result } from '@edgar/core';
import {
  createDatabase,
  defaultSessionLimits,
  parseDatabaseURL,
  type Database,
} from '@edgar/database';
import { resolve } from 'node:path';

/**
 * Opens the database a workspace names, with a pool of one connection.
 * @param folder The workspace folder.
 * @param environment The process's variables.
 * @returns The typed database (destroy it when done), or the problems that kept it closed.
 */
export async function openWorkspaceDatabase(
  folder: string,
  environment: Environment,
): Promise<Result<Database, Problems>> {
  const root = resolve(folder);
  const workspace = await loadWorkspace(root);
  if (!workspace.ok) return workspace;
  const variables = await readWorkspaceEnvironment(root, environment);
  const variable = workspace.value.file.database.url_variable;
  const url = parseDatabaseURL(variables[variable] ?? '', variable);
  if (!url.ok) return err(url.error);
  return ok(createDatabase({ ...defaultSessionLimits, url: url.value, poolSize: 1 }));
}
