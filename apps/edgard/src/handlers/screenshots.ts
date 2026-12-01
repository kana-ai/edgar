import { ok } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { posix } from 'node:path';
import type { Handler } from '../http/pipeline';
import { findRun } from './record';

/** The most images one run lists, as many as the route answers. */
const imageLimit = 200;

/**
 * Builds the handler that lists the images a run kept as evidence, such as screenshots of its stack, in path order: each by its file name and the public name `/pub/` serves it under.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createRunsScreenshots(dependencies: {
  readonly database: Database;
}): Handler<'runsScreenshots'> {
  const { database } = dependencies;
  return async (input, context) => {
    const found = await findRun(database, context.scope, input.runId);
    if (!found.ok) return found;
    const rows = await read(database, (reader) =>
      reader
        .selectFrom('artifacts')
        .select(['path', 'public_name'])
        .where('run_id', '=', input.runId)
        .where('public_name', 'is not', null)
        .orderBy('path')
        .limit(imageLimit)
        .execute(),
    );
    if (!rows.ok) return rows;
    return ok({
      images: rows.value.flatMap((row) =>
        row.public_name === null
          ? []
          : [{ name: posix.basename(row.path), publicName: row.public_name }],
      ),
    });
  };
}
