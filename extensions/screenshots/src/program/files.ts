import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The most files of a copy that are listed. */
export const fileLimit = 50_000;

/** Folders whose files a project did not write. */
const foreign = new Set(['node_modules', 'bower_components', 'vendor']);

/** The scripts of a package that make or serve pages. */
const buildScripts = ['build', 'dev', 'start', 'preview', 'storybook', 'build-storybook'];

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
 * Names the folders whose package makes or serves its pages with a script.
 * @param top The folder.
 * @param files Its files.
 * @returns The folders, `.` for the top.
 */
export async function buildersOf(top: string, files: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const file of files) {
    if (file !== 'package.json' && !file.endsWith('/package.json')) continue;
    const read = await jsonOf(join(top, file));
    const scripts = isFields(read) ? read['scripts'] : undefined;
    if (isFields(scripts) && buildScripts.some((name) => typeof scripts[name] === 'string'))
      found.push(file === 'package.json' ? '.' : file.slice(0, -'/package.json'.length));
  }
  return found;
}
