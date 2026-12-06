import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inside } from './site.ts';

/** The most files of a copy that are listed. */
export const fileLimit = 50_000;

/** Folders whose files a project did not write. */
const foreign = new Set(['node_modules', 'bower_components', 'vendor']);

/** The script of a package that builds its stories. */
export const storyScript = 'build-storybook';

/** The scripts of a package that make or serve pages. */
const buildScripts = new Set(['build', 'dev', 'start', 'preview', 'storybook', storyScript]);

/** The lists of a package's settings that name the packages it needs. */
export const needing = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

/** The folder of a package that says how its stories are drawn. */
export const drawnBy = '.storybook';

/** A file that imports others or is imported without its ending. */
export const importing = /\.(?:m?[jt]sx?|vue|svelte|astro|css|scss|sass|less)$/i;

/** The longest file whose imports are read, in characters. */
const sourceLimit = 500_000;

/** A package of the copy: its folder, its name, its scripts and the names of what it takes from outside. */
export interface Package {
  readonly folder: string;
  readonly name: string | undefined;
  readonly scripts: readonly string[];
  readonly needs: readonly string[];
}

/**
 * Lists the files of a folder by path, in one stable order, without hidden ones, installed packages or anything behind a link.
 * @param top The folder.
 * @param limit The most files to list.
 * @returns The files, as the folder sees them.
 */
export async function listed(top: string, limit: number): Promise<string[]> {
  const files: string[] = [];
  const folders = [''];
  while (folders.length > 0 && files.length < limit) {
    const folder = folders.shift() ?? '';
    const entries = await readdir(join(top, folder), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.') || foreign.has(entry.name)) continue;
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  return files.toSorted().slice(0, limit);
}

/**
 * Tells an object from any other value.
 * @param value The value.
 * @returns True for an object.
 */
export function isFields(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

/**
 * Reads JSON the project wrote.
 * @param path The file.
 * @returns The value, or undefined when there is none to read.
 */
export async function jsonOf(path: string): Promise<unknown> {
  return readFile(path, 'utf8')
    .then((text): unknown => JSON.parse(text))
    .catch(() => undefined);
}

/**
 * Reads the packages of the copy.
 * @param top The folder.
 * @param files Its files.
 * @returns The packages.
 */
export async function packagesOf(top: string, files: readonly string[]): Promise<Package[]> {
  const found: Package[] = [];
  for (const file of files) {
    if (file !== 'package.json' && !file.endsWith('/package.json')) continue;
    const read = await jsonOf(join(top, file));
    if (!isFields(read)) continue;
    const { name, scripts } = read;
    const named = isFields(scripts) ? scripts : {};
    found.push({
      folder: file === 'package.json' ? '.' : file.slice(0, -'/package.json'.length),
      name: typeof name === 'string' ? name : undefined,
      scripts: Object.keys(named).filter((script) => typeof named[script] === 'string'),
      needs: needing.flatMap((list) => (isFields(read[list]) ? Object.keys(read[list]) : [])),
    });
  }
  return found;
}

/**
 * Names the folders whose package makes or serves its pages with a script.
 * @param packages The packages of the copy.
 * @returns The folders, `.` for the top.
 */
export function buildersOf(packages: readonly Package[]): string[] {
  return packages
    .filter(({ scripts }) => scripts.some((name) => buildScripts.has(name)))
    .map(({ folder }) => folder);
}

/**
 * Names, for each named package, the built folders whose package needs it, such as an app that uses a package of the workspace.
 * @param packages The packages of the copy.
 * @param builders The folders that build their pages.
 * @returns The folders that need each package, by its folder; a package none needs is left out.
 */
export function usersOf(
  packages: readonly Package[],
  builders: readonly string[],
): Map<string, string[]> {
  const built = packages.filter(({ folder }) => builders.includes(folder));
  return new Map(
    packages.flatMap(({ name, folder }) => {
      if (name === undefined) return [];
      const users = built.filter((user) => user.folder !== folder && user.needs.includes(name));
      return users.length === 0 ? [] : [[folder, users.map((user) => user.folder)]];
    }),
  );
}

/**
 * Names the folders whose package tells stories.
 * @param packages The packages of the copy.
 * @returns The folders, `.` for the top.
 */
export function tellersOf(packages: readonly Package[]): string[] {
  return packages
    .filter(({ scripts }) => scripts.includes(storyScript))
    .map(({ folder }) => folder);
}

/**
 * Reads the files of the copy that import others, with those that say how stories are drawn; none too large to be written by hand.
 * @param top The folder.
 * @param files Its files.
 * @param tellers The folders whose package tells stories.
 * @returns The files with their text.
 */
export async function sourcesOf(
  top: string,
  files: readonly string[],
  tellers: readonly string[],
): Promise<Map<string, string>> {
  const drawing: string[] = [];
  for (const folder of tellers) {
    const place = inside(folder, drawnBy);
    const names = await listed(join(top, place), fileLimit);
    drawing.push(...names.map((name) => `${place}/${name}`));
  }
  const sources = new Map<string, string>();
  for (const file of [...files, ...drawing]) {
    if (!importing.test(file)) continue;
    const text = await readFile(join(top, file), 'utf8').catch(() => '');
    if (text !== '' && text.length <= sourceLimit) sources.set(file, text);
  }
  return sources;
}
