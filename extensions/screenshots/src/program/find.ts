import {
  buildersOf,
  fileLimit,
  listed,
  packagesOf,
  sourcesOf,
  tellersOf,
  usersOf,
} from './files.ts';
import { graphOf, reached } from './graph.ts';
import type { Found } from './shapes.ts';
import { siteOf } from './site.ts';
import { storiesOf } from './stories.ts';

/**
 * Finds what a change reaches: stories before pages, since they show the part that changed and need no server.
 * @param top The copy.
 * @param changed The changed files, deleted ones included.
 * @returns What was found.
 */
export async function sought(top: string, changed: readonly string[]): Promise<Found> {
  const files = await listed(top, fileLimit);
  const packages = await packagesOf(top, files);
  const tellers = tellersOf(packages);
  if (tellers.length > 0) {
    const folders = new Map(
      packages.flatMap(({ name, folder }) => (name === undefined ? [] : [[name, folder]])),
    );
    const outside = new Set(packages.flatMap(({ needs }) => needs));
    const graph = graphOf(await sourcesOf(top, files, tellers), { folders, outside });
    const told = storiesOf(files, reached(graph, changed), changed, tellers);
    if (told !== undefined) return { kind: 'stories', ...told };
  }
  const builders = buildersOf(packages);
  return siteOf(files, changed, builders, usersOf(packages, builders));
}
