import { isFields } from './files.ts';
import { foldersOf, inside, pagesOf, within } from './site.ts';

/** How a package's dependencies are installed: where, by what program, and with which arguments. */
export interface Install {
  readonly root: string;
  readonly program: string;
  readonly arguments: readonly string[];
}

/** Installs a package whose own scripts pnpm does not run, where its newer releases fail the install; the scripts stay unrun. */
const allowance = '--config.strict-dep-builds=false';

/** The lockfiles, and how the program that wrote each installs from it without changing it. */
const locks: readonly (readonly [file: string, program: string, arguments_: readonly string[]])[] =
  [
    ['pnpm-lock.yaml', 'pnpm', ['install', '--frozen-lockfile', allowance]],
    ['bun.lock', 'bun', ['install', '--frozen-lockfile']],
    ['bun.lockb', 'bun', ['install', '--frozen-lockfile']],
    ['yarn.lock', 'yarn', ['install', '--frozen-lockfile']],
    ['package-lock.json', 'npm', ['ci', '--no-audit', '--no-fund']],
    ['npm-shrinkwrap.json', 'npm', ['ci', '--no-audit', '--no-fund']],
  ];

/** The scripts that serve a package's pages, the one nearest to production first. */
const serving = ['start', 'preview', 'dev'];

/**
 * Finds how a package is installed: by the lockfile nearest over it, else by npm in its own folder.
 * shortcut: a workspace without a lockfile installs the one package alone; read its workspaces if projects need it.
 * @param files The files of the copy.
 * @param folder The package's folder.
 * @returns The install.
 */
export function installOf(files: readonly string[], folder: string): Install {
  const known = new Set(files);
  for (const root of foldersOf(inside(folder, 'package.json')).toReversed())
    for (const [file, program, given] of locks)
      if (known.has(inside(root, file))) return { root, program, arguments: given };
  const alone = ['install', '--no-audit', '--no-fund', '--no-package-lock'];
  return { root: folder, program: 'npm', arguments: alone };
}

/**
 * Reads which scripts of a package make its pages and serve them.
 * @param value The package.
 * @returns Whether it builds, and the script that serves, if one does.
 */
export function scriptsOf(value: unknown): {
  readonly build: boolean;
  readonly serve: string | undefined;
} {
  const scripts = isFields(value) ? value['scripts'] : undefined;
  const has = (name: string): boolean => isFields(scripts) && typeof scripts[name] === 'string';
  return { build: has('build'), serve: serving.find(has) };
}

/**
 * Finds the folder a build made: the topmost one it wrote an index page in, else the topmost with an index page nearest over what it wrote; inside the package before outside it.
 * @param before The files before the build, each with a mark that changes when it is written.
 * @param after The files after it.
 * @param folder The package's folder.
 * @returns The folder, the pages to start from and whether it is one page that draws every address, or undefined when the build made no page.
 */
export function outputOf(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  folder: string,
):
  | { readonly root: string; readonly entries: readonly string[]; readonly single: boolean }
  | undefined {
  const written = [...after.keys()].filter((file) => before.get(file) !== after.get(file));
  const indexes = written.filter((file) => /(?:^|\/)index\.html$/.test(file));
  const made = indexes.map((file) => foldersOf(file).at(-1) ?? '.');
  const over = written.flatMap((file) => {
    const near = foldersOf(file).findLast((top) => after.has(inside(top, 'index.html')));
    return near === undefined ? [] : [near];
  });
  const root = nearest(made.length > 0 ? made : over, folder);
  if (root === undefined) return undefined;
  const pages = pagesOf([...after.keys()], root);
  const own = pages.filter((page) => page !== '404.html');
  return { root, entries: pages, single: own.length === 1 };
}

/**
 * Finds the folder a build of stories made: the topmost one it wrote an index and a frame in, inside the package before outside it.
 * @param before The files before the build, each with a mark that changes when it is written.
 * @param after The files after it.
 * @param folder The package's folder.
 * @returns The folder, or undefined when the build made none.
 */
export function bookOf(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  folder: string,
): string | undefined {
  const fresh = (file: string): boolean => after.has(file) && before.get(file) !== after.get(file);
  const books = [...after.keys()]
    .filter((file) => /(?:^|\/)iframe\.html$/.test(file) && fresh(file))
    .map((file) => foldersOf(file).at(-1) ?? '.')
    .filter((top) => fresh(inside(top, 'index.json')));
  return nearest(books, folder);
}

/**
 * Picks the topmost of some folders, inside the package before outside it.
 * @param folders The folders.
 * @param folder The package's folder.
 * @returns The folder, or undefined when there is none.
 */
function nearest(folders: readonly string[], folder: string): string | undefined {
  const [first] = folders.toSorted(
    (left, right) =>
      rank(folder, left) - rank(folder, right) ||
      depth(left) - depth(right) ||
      (left < right ? -1 : 1),
  );
  return first;
}

/**
 * Ranks a folder by whether it is inside the package's.
 * @param folder The package's folder.
 * @param other The folder.
 * @returns 0 inside, 1 outside.
 */
function rank(folder: string, other: string): number {
  return other === folder || within(folder, other) !== undefined ? 0 : 1;
}

/**
 * Counts how deep a folder is.
 * @param folder The folder.
 * @returns The depth, 0 at the top.
 */
function depth(folder: string): number {
  return folder === '.' ? 0 : folder.split('/').length;
}
