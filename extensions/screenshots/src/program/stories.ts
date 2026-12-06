import { posix } from 'node:path';
import { drawnBy } from './files.ts';
import { isFields } from './site.ts';
import { foldersOf, inside, pageLimit } from './site.ts';

/** The most story files shown of a change. */
const storyLimit = 10;

/** A file that tells stories. */
const storyFile = /\.(?:stories|story)\.(?:m?[jt]sx?|svelte|vue)$/i;

/** The stories a change reaches: the folder whose package tells them, and their files, nearest first. */
export interface Told {
  readonly folder: string;
  readonly stories: readonly string[];
}

/**
 * Finds the folder whose package tells the stories of a file: the nearest over it, else the only one there is.
 * @param path The file.
 * @param tellers The folders whose package tells stories.
 * @returns The folder, or undefined when none does.
 */
function tellerOf(path: string, tellers: readonly string[]): string | undefined {
  const over = foldersOf(path).findLast((folder) => tellers.includes(folder));
  return over ?? (tellers.length === 1 ? tellers[0] : undefined);
}

/**
 * Names what a file is about: its own name without its endings, or its folder's for an index file.
 * @param path The file.
 * @returns The name.
 */
function subjectOf(path: string): string {
  const [name = ''] = posix.basename(path).split('.');
  return (name === 'index' ? posix.basename(posix.dirname(path)) : name).toLowerCase();
}

/**
 * Counts how many imports a story is away from a change: its own, or one more than how its package draws every story.
 * @param path The story's file.
 * @param folder The folder whose package tells it.
 * @param away What the change reaches, by how many imports it is away.
 * @returns How many, or undefined when it is not reached.
 */
function awayOf(
  path: string,
  folder: string,
  away: ReadonlyMap<string, number>,
): number | undefined {
  const drawn = [...away].flatMap(([file, at]) =>
    file.startsWith(`${inside(folder, drawnBy)}/`) ? [at + 1] : [],
  );
  const ways = [...drawn, ...[away.get(path) ?? []].flat()];
  return ways.length === 0 ? undefined : Math.min(...ways);
}

/**
 * Finds the stories a change reaches: those of the package with the nearest one, nearest first, one named as a changed file before others as near.
 * shortcut: a change over several packages that tell stories shows one of them; look at each if projects need it.
 * @param files The files of the copy.
 * @param away What the change reaches, by how many imports it is away.
 * @param changed The changed files, deleted ones included.
 * @param tellers The folders whose package tells stories.
 * @returns The stories, or undefined when it reaches none.
 */
export function storiesOf(
  files: readonly string[],
  away: ReadonlyMap<string, number>,
  changed: readonly string[],
  tellers: readonly string[],
): Told | undefined {
  const subjects = new Set(changed.map(subjectOf));
  const told = new Map<string, { path: string; at: number }[]>();
  for (const path of new Set([...files, ...changed])) {
    const folder = storyFile.test(path) ? tellerOf(path, tellers) : undefined;
    const at = folder === undefined ? undefined : awayOf(path, folder, away);
    if (folder === undefined || at === undefined) continue;
    told.set(folder, [...(told.get(folder) ?? []), { path, at }]);
  }
  const rank = (path: string): number => (subjects.has(subjectOf(path)) ? 0 : 1);
  const sorted = [...told].map(([folder, found]) => ({
    folder,
    found: found.toSorted(
      (left, right) =>
        left.at - right.at ||
        rank(left.path) - rank(right.path) ||
        (left.path < right.path ? -1 : 1),
    ),
  }));
  const [most] = sorted.toSorted(
    (left, right) =>
      (left.found[0]?.at ?? 0) - (right.found[0]?.at ?? 0) ||
      right.found.length - left.found.length ||
      (left.folder < right.folder ? -1 : 1),
  );
  if (most === undefined) return undefined;
  const stories = most.found.slice(0, storyLimit).map(({ path }) => path);
  return { folder: most.folder, stories };
}

/**
 * Names the stories of some files, as a built index lists them.
 * @param index The index.
 * @param folder The folder whose package was built.
 * @param stories The story files.
 * @returns The names, in the order of the files, as many as are looked at.
 */
export function toldIn(index: unknown, folder: string, stories: readonly string[]): string[] {
  const entries = isFields(index) && isFields(index['entries']) ? index['entries'] : {};
  const listed = Object.values(entries).flatMap((entry) => {
    if (!isFields(entry) || entry['type'] !== 'story') return [];
    const { id, importPath } = entry;
    if (typeof id !== 'string' || typeof importPath !== 'string') return [];
    return [{ id, file: posix.join(folder, importPath) }];
  });
  return stories
    .flatMap((file) => listed.filter((story) => story.file === file).map(({ id }) => id))
    .slice(0, pageLimit);
}

/**
 * Writes a story as the address of the frame that draws it alone.
 * @param path The story's name, as a walk asks for it.
 * @returns The address's path.
 */
export function storyAt(path: string): string {
  return `/iframe.html?viewMode=story&id=${path.slice(1)}`;
}
