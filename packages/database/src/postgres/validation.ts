import { err, ok, problem, type Problem, type Problems, type Result } from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';
import type { QueryRows } from './connection';

const minimumServerVersion = 180_000;

/** The extensions Edgar needs from the database. */
export const requiredExtensions = ['pg_search', 'vector'] as const;

/** One required extension: its version, and whether it is already installed. */
export interface ExtensionState {
  readonly name: string;
  readonly version: string;
  readonly installed: boolean;
}

/** What the database offers Edgar. */
export interface DatabaseInfo {
  readonly majorVersion: number;
  readonly extensions: readonly ExtensionState[];
}

const VersionRows = z.tuple([z.object({ server_version_num: z.coerce.number().int() })]);
const ExtensionRows = z.array(
  z.object({
    name: z.string(),
    default_version: z.string(),
    installed_version: z.string().nullable(),
  }),
);

/**
 * Checks that the server is Postgres 18 or newer and offers every extension Edgar needs.
 * @param query Runs one statement on an open connection.
 * @returns What the database offers, or every problem found.
 */
export async function validateDatabase(query: QueryRows): Promise<Result<DatabaseInfo, Problems>> {
  const version = VersionRows.safeParse(await query('show server_version_num'));
  const extensions = ExtensionRows.safeParse(
    await query(
      'select name, default_version, installed_version from pg_available_extensions where name = any($1)',
      [requiredExtensions],
    ),
  );
  if (!version.success || !extensions.success)
    return err([problem(errors, 'error_database_unreadable')]);
  const serverVersion = version.data[0].server_version_num;
  const majorVersion = Math.floor(serverVersion / 10_000);
  const problems: Problem[] = [];
  if (serverVersion < minimumServerVersion) {
    problems.push(problem(errors, 'error_database_too_old', { major: majorVersion }));
  }
  for (const extension of requiredExtensions) {
    if (!extensions.data.some((row) => row.name === extension)) {
      problems.push(problem(errors, 'error_database_extension_missing', { extension }));
    }
  }
  if (problems.length > 0) return err(problems);
  return ok({
    majorVersion,
    extensions: extensions.data.map((row) => ({
      name: row.name,
      version: row.installed_version ?? row.default_version,
      installed: row.installed_version !== null,
    })),
  });
}
