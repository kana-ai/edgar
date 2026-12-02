import { posix } from 'node:path';
import { importing } from './files.ts';

/** The packages of a copy: the folder of each by its name, and the names its packages take from outside. */
export interface Packages {
  readonly folders: ReadonlyMap<string, string>;
  readonly outside: ReadonlySet<string>;
}

/** Who imports each file: the importers by the stem of what they import, and by the name of the package. */
export interface Graph {
  readonly importers: ReadonlyMap<string, readonly string[]>;
  readonly packages: Packages;
}

/** What scripts and styles write before the name of what they import. */
const named =
  /(?:\bfrom|\bimport|\b(?:import|require)\s*\(|@import(?:\s+url\()?|@use|@forward)\s*['"]([^'"\n]{1,300})['"]/g;

/**
 * Finds what a file imports, by its text.
 * @param text The text.
 * @returns The names, as they are written.
 */
export function importsOf(text: string): string[] {
  return [...text.matchAll(named)].flatMap(([, name]) => (name === undefined ? [] : [name]));
}

/**
 * Cuts a file's path to what an import of it may be written as: without its ending, or its folder for an index file.
 * @param path The path.
 * @returns The stem.
 */
function stemOf(path: string): string {
  const bare = path.replace(importing, '');
  return bare.endsWith('/index') ? bare.slice(0, -'/index'.length) : bare;
}

/**
 * Names the package an import asks for.
 * @param name The import.
 * @returns The package's name.
 */
function packageOf(name: string): string {
  return name
    .split('/')
    .slice(0, name.startsWith('@') ? 2 : 1)
    .join('/');
}

/**
 * Counts how many folders two paths share from the top.
 * @param left One path.
 * @param right The other.
 * @returns How many.
 */
function shared(left: string, right: string): number {
  const others = right.split('/');
  const parts = left.split('/');
  const apart = parts.findIndex((part, index) => part !== others[index]);
  return apart === -1 ? parts.length : apart;
}

/**
 * Finds the stem an import written from a root the project named means: the one that ends with it, nearest to the file that writes it.
 * @param name The import, without its root.
 * @param from The file that writes it.
 * @param stems The stems of the copy, by their last part.
 * @returns The stem, or undefined when none ends with it.
 */
function aliased(
  name: string,
  from: string,
  stems: ReadonlyMap<string, readonly string[]>,
): string | undefined {
  const wanted = stemOf(name);
  const last = wanted.split('/').at(-1) ?? '';
  const [near] = (stems.get(last) ?? [])
    .filter((stem) => stem === wanted || stem.endsWith(`/${wanted}`))
    .toSorted((left, right) => shared(right, from) - shared(left, from) || (left < right ? -1 : 1));
  return near;
}

/**
 * Finds the stems of a package of the copy that an import of it names: those that end with the path it writes, or the package's index when it writes none.
 * @param name The import.
 * @param folder The package's folder.
 * @param stems The stems of the copy, by their last part.
 * @returns The stems.
 */
function packaged(
  name: string,
  folder: string,
  stems: ReadonlyMap<string, readonly string[]>,
): readonly string[] {
  const path = stemOf(
    name
      .split('/')
      .slice(name.startsWith('@') ? 2 : 1)
      .join('/'),
  );
  const last = path.split('/').at(-1) ?? '';
  if (path !== '')
    return (stems.get(last) ?? []).filter(
      (stem) => stem.startsWith(`${folder}/`) && stem.endsWith(`/${path}`),
    );
  const entries = [folder, `${folder}/src`];
  return entries.filter((entry) => stems.get(entry.split('/').at(-1) ?? '')?.includes(entry));
}

/**
 * Says what one import asks for.
 * @param name The import.
 * @param from The file that writes it.
 * @param packages The packages of the copy.
 * @param stems The stems of the copy, by their last part.
 * @returns The stems, the name of a package of the copy when it names none of its files, or nothing for what is outside.
 */
function targetsOf(
  name: string,
  from: string,
  packages: Packages,
  stems: ReadonlyMap<string, readonly string[]>,
): readonly string[] {
  if (name.startsWith('.')) return [stemOf(posix.join(posix.dirname(from), name))];
  const asked = packageOf(name);
  const folder = packages.folders.get(asked);
  if (folder !== undefined) {
    const files = packaged(name, folder, stems);
    return files.length > 0 ? files : [asked];
  }
  if (packages.outside.has(asked) || name.startsWith('node:')) return [];
  const rest = name.split('/').slice(1).join('/');
  const near = rest === '' ? undefined : aliased(rest, from, stems);
  return near === undefined ? [] : [near];
}

/**
 * Reads who imports whom, by the text of the files.
 * shortcut: an import through a name a bundler or tsconfig gives another path is found only when the path ends the same; read their settings if projects need it.
 * @param sources The files with their text.
 * @param packages The packages of the copy.
 * @returns The graph.
 */
export function graphOf(sources: ReadonlyMap<string, string>, packages: Packages): Graph {
  const stems = new Map<string, string[]>();
  for (const path of sources.keys()) {
    const stem = stemOf(path);
    const last = stem.split('/').at(-1) ?? '';
    stems.set(last, [...(stems.get(last) ?? []), stem]);
  }
  const importers = new Map<string, string[]>();
  for (const [path, text] of sources)
    for (const target of new Set(
      importsOf(text).flatMap((name) => targetsOf(name, path, packages, stems)),
    )) {
      const known = importers.get(target);
      if (known === undefined) importers.set(target, [path]);
      else known.push(path);
    }
  return { importers, packages };
}

/**
 * Names the package a file is in.
 * @param path The file.
 * @param packages The packages of the copy.
 * @returns The package's name, or undefined when it is in none.
 */
function homeOf(path: string, packages: Packages): string | undefined {
  return [...packages.folders]
    .filter(([, folder]) => path.startsWith(`${folder}/`))
    .toSorted(([, left], [, right]) => right.length - left.length)[0]?.[0];
}

/**
 * Finds what a change reaches: the files that import a changed one, those that import these, and so on; what imports a package of the copy is one step further than what imports the file.
 * @param graph The graph.
 * @param changed The changed files, deleted ones included.
 * @returns The files by how many imports they are away.
 */
export function reached(graph: Graph, changed: readonly string[]): ReadonlyMap<string, number> {
  const found = new Map(changed.map((path) => [path, 0]));
  let far: { readonly name: string; readonly at: number }[] = [];
  let edge = [...found.keys()];
  for (let at = 1; edge.length > 0 || far.length > 0; at += 1) {
    const homes = edge.flatMap((path) => homeOf(path, graph.packages) ?? []);
    const names = [
      ...edge.map(stemOf),
      ...far.filter((name) => name.at === at).map(({ name }) => name),
    ];
    far = homes.map((name) => ({ name, at: at + 1 }));
    const next = names.flatMap((name) => graph.importers.get(name) ?? []);
    edge = [];
    for (const path of next)
      if (!found.has(path)) {
        found.set(path, at);
        edge.push(path);
      }
  }
  return found;
}
