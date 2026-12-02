import { ok } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { posix } from 'node:path';
import { evidenceFolder } from '../cards/evidence';
import type { Handler } from '../http/pipeline';
import { evidenceSaid } from './evidence';
import { findRun } from './record';

/** The most images one run lists, as many as the route answers. */
const imageLimit = 200;

/**
 * Builds the handler that lists the images a run kept as evidence, such as screenshots, as the providers showed them: in their order, each by the words of its mark, and any other after them in path order by its file name, none of an earlier time they were taken, with the public name `/pub/` serves it under; and the lines the providers wrote beside them, such as why there is no image.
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
        .execute(),
    );
    if (!rows.ok) return rows;
    const said = await evidenceSaid(database, input.runId);
    if (!said.ok) return said;
    const { labels, folders, notes } = said.value;
    const places = [...labels.keys()];
    const placeOf = (path: string) => (labels.has(path) ? places.indexOf(path) : places.length);
    const images = rows.value
      .filter(({ path }) => {
        const mount = posix.relative(evidenceFolder, path).split('/')[0] ?? '';
        return !folders.has(mount) || folders.get(mount) === posix.dirname(path);
      })
      .slice(0, imageLimit)
      .toSorted((left, right) => placeOf(left.path) - placeOf(right.path))
      .flatMap(({ path, public_name: publicName }) =>
        publicName === null ? [] : [{ name: labels.get(path) ?? posix.basename(path), publicName }],
      );
    return ok({ images, notes: [...notes] });
  };
}
