import type { Found } from './shapes';

/** The most pages a look starts from, and the most it looks at. */
export const pageLimit = 40;

/** A page, a template a server fills, or a file only a page is made of. */
const pageFile =
  /(?:\.(?:html?|css|scss|sass|less|styl|pcss|postcss|jsx|tsx|vue|svelte|astro|mdx|hbs|handlebars|ejs|pug|jade|njk|nunjucks|liquid|erb|haml|slim|twig|mustache|jinja2?|j2|gohtml|tmpl|cshtml|razor|heex|leex|eex|jsp)|\.blade\.php)$/i;

/** The settings of a framework, a build tool or a story book, which a page may be made of and which mark a folder of pages. */
const frameworkFile =
  /(?:^|\/)(?:(?:vite|next|nuxt|astro|svelte|remix|gatsby|webpack|rollup|rspack|tailwind|postcss|quasar|vue)\.config\.[cm]?[jt]s|angular\.json|\.storybook(?:\/[^/]+)?)$/i;

/** A script of a server that fills pages, in a folder of its views or templates. */
const viewFile = /(?:^|\/)(?:views?|templates?|resources)\/(?:[^/]+\/)*[^/]+\.php$/i;

/** Design tokens, which pages are drawn with. */
const tokensFile = /(?:^|\/)(?:[\w.-]*tokens?\.json|tokens\/(?:[^/]+\/)*[^/]+\.json)$/i;

/** The settings of a package. */
const packageFile = /(?:^|\/)package\.json$/i;

/** The settings of a compiler, which say too little alone to tell a reader there is no picture. */
const compilerFile = /(?:^|\/)tsconfig(?:\.[\w-]+)?\.json$/i;

/** The packages a page is drawn with: frameworks, their build tools and style sheet tools. */
const drawingPackage =
  /^(?:react|react-dom|preact|vue|svelte|solid-js|lit|next|nuxt|astro|gatsby|vite|webpack|parcel|tailwindcss|postcss|sass|less|storybook|@angular\/.+|@sveltejs\/.+|@remix-run\/.+|@storybook\/.+|@vitejs\/.+)$/;

/** A file a page may be made of, which a program with no page has too. */
const partFile = /\.(?:m?js|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf)$/i;

/** A script, which draws a page only below a folder of pages. */
const scriptFile = /\.(?:m?ts|m?js)$/i;

/** The lists of a package's settings that name the packages it needs. */
export const needing = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

/**
 * Tells an object from any other value.
 * @param value The value.
 * @returns True for an object.
 */
export function isFields(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

/** A file a browser opens as a page. */
const htmlFile = /\.html?$/i;

/**
 * Says what a file does for a page, by its name.
 * @param path The file.
 * @returns `page` when only a page is made of it, `part` when a page may be, `script` when one that is built may be, `none` otherwise.
 */
export function drawn(path: string): 'page' | 'part' | 'script' | 'none' {
  const weight = weightOf(path);
  switch (weight) {
    case 'page':
      return 'page';
    case 'setting':
    case 'package':
    case 'compiler':
      return 'part';
    case 'loose':
      return partFile.test(path) ? 'part' : 'script';
    case 'none':
      return 'none';
    default:
      weight satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Tells whether a file's name marks its folder as one of pages: a page's file, or the settings of a framework.
 * @param name The file's name or path.
 * @returns True when it does.
 */
export function marks(name: string): boolean {
  return pageFile.test(name) || frameworkFile.test(name);
}

/**
 * Says how much a changed file tells of a page, by its name, before anything is built.
 * @param path The file.
 * @returns `page` for a page's own file, `setting` for the settings of a framework or design tokens, `package` and `compiler` for those settings, `loose` for a script or a picture a program with no page has too, `none` otherwise.
 */
export function weightOf(
  path: string,
): 'page' | 'setting' | 'package' | 'compiler' | 'loose' | 'none' {
  if (pageFile.test(path) || viewFile.test(path)) return 'page';
  if (frameworkFile.test(path) || tokensFile.test(path)) return 'setting';
  if (packageFile.test(path)) return 'package';
  if (compilerFile.test(path)) return 'compiler';
  return partFile.test(path) || scriptFile.test(path) ? 'loose' : 'none';
}

/**
 * Tells whether a package is one pages are drawn with, such as a framework or its build tool.
 * @param name The package's name.
 * @returns True when it is.
 */
export function drawsWith(name: string): boolean {
  return drawingPackage.test(name);
}

/**
 * Lists the folders a file is in, the top of the repository first.
 * @param path The file.
 * @returns The folders, `.` first.
 */
export function foldersOf(path: string): string[] {
  const parts = path.split('/').slice(0, -1);
  return ['.', ...parts.map((_, index) => parts.slice(0, index + 1).join('/'))];
}

/**
 * Names a file in a folder of the repository.
 * @param folder The folder, `.` for the top.
 * @param name The file's path in it.
 * @returns The file's path from the top.
 */
export function inside(folder: string, name: string): string {
  return folder === '.' ? name : `${folder}/${name}`;
}

/**
 * Names a file as its folder sees it.
 * @param folder The folder, `.` for the top.
 * @param path The file's path from the top.
 * @returns The path in the folder, or undefined when the file is not in it.
 */
export function within(folder: string, path: string): string | undefined {
  if (folder === '.') return path;
  return path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : undefined;
}

/**
 * Tells whether a changed file of a folder that builds its pages can draw one: a page's file always, and any other file where the folder has the files of a page.
 * @param files The files of the copy.
 * @param builder The folder.
 * @param path The changed file.
 * @returns True when it can.
 */
function reaches(files: ReadonlySet<string>, builder: string, path: string): boolean {
  if (pageFile.test(path)) return true;
  return [...files].some((file) => {
    const name = within(builder, file);
    return name !== undefined && pageFile.test(name);
  });
}

/**
 * Finds the folder of pages that uses the package a file is in, and has the files of a page.
 * @param files The files of the copy.
 * @param users The folders of pages that use each package, by the package's folder.
 * @param folders The folders the file is in, the top first.
 * @returns The folder, or undefined when none does.
 */
function userOf(
  files: ReadonlySet<string>,
  users: ReadonlyMap<string, readonly string[]>,
  folders: readonly string[],
): string | undefined {
  const owner = folders.findLast((folder) => users.has(folder));
  const paged = (folder: string) =>
    [...files].some((file) => pageFile.test(within(folder, file) ?? ''));
  return owner === undefined ? undefined : users.get(owner)?.find(paged);
}

/**
 * Finds what one changed file calls for: the built folder it is in, the built folder of pages that uses its package, the topmost folder with an index page over it, or the top of the repository for a page with neither.
 * @param files The files of the copy.
 * @param built The folders that build their pages.
 * @param users The folders of pages that use each package, by the package's folder.
 * @param path The changed file.
 * @returns The folder and whether it is built, or undefined when the file draws nothing.
 */
function placeOf(
  files: ReadonlySet<string>,
  built: ReadonlySet<string>,
  users: ReadonlyMap<string, readonly string[]>,
  path: string,
): { readonly folder: string; readonly build: boolean } | undefined {
  const does = drawn(path);
  if (does === 'none') return undefined;
  const folders = foldersOf(path);
  const builder = folders.findLast((folder) => built.has(folder));
  if (builder !== undefined && reaches(files, builder, path))
    return { folder: builder, build: true };
  const user = userOf(files, users, folders);
  if (user !== undefined) return { folder: user, build: true };
  if (builder !== undefined || does === 'script') return undefined;
  const indexed = folders.find((folder) => files.has(inside(folder, 'index.html')));
  if (indexed !== undefined) return { folder: indexed, build: false };
  return does === 'page' ? { folder: '.', build: false } : undefined;
}

/**
 * Lists the pages of a folder, nearest first, its index page before the others beside it.
 * @param files The files of the copy.
 * @param folder The folder.
 * @returns At most as many as a look starts from, as the folder sees them.
 */
export function pagesOf(files: readonly string[], folder: string): string[] {
  const order = (name: string): number =>
    name.split('/').length * 2 + (name.endsWith('index.html') ? 0 : 1);
  return namedIn(files, folder)
    .toSorted((left, right) => order(left) - order(right) || (left < right ? -1 : 1))
    .slice(0, pageLimit);
}

/**
 * Picks the pages that are in a folder.
 * @param files The files.
 * @param folder The folder.
 * @returns The pages, as the folder sees them.
 */
function namedIn(files: readonly string[], folder: string): string[] {
  return files.flatMap((path) => {
    const name = within(folder, path);
    return name !== undefined && htmlFile.test(name) ? [name] : [];
  });
}

/**
 * Lists the pages a look at a folder starts from: its index page and the changed pages, or every page, nearest first, when it has no index page.
 * @param files The files of the copy.
 * @param changed The changed files.
 * @param folder The folder.
 * @returns The pages, as the folder sees them.
 */
function entriesOf(
  files: readonly string[],
  changed: readonly string[],
  folder: string,
): readonly string[] {
  const index = files.includes(inside(folder, 'index.html')) ? ['index.html'] : [];
  const every = index.length > 0 ? [] : pagesOf(files, folder);
  return [...new Set([...index, ...namedIn(changed, folder), ...every])].slice(0, pageLimit);
}

/**
 * Finds the pages a change reaches: the folder most of its drawing files call for.
 * shortcut: a change over several folders of pages shows the one with most of it; look at each if projects need it.
 * @param files The files of the copy.
 * @param changed The changed files, deleted ones included.
 * @param builds The folders that build their pages.
 * @param users The folders of pages that use each package, by the package's folder.
 * @returns What was found.
 */
export function siteOf(
  files: readonly string[],
  changed: readonly string[],
  builds: readonly string[],
  users: ReadonlyMap<string, readonly string[]> = new Map(),
): Found {
  const known = new Set(files);
  const built = new Set(builds);
  const votes = new Map<string, { build: boolean; count: number }>();
  for (const path of changed) {
    const place = placeOf(known, built, users, path);
    if (place === undefined) continue;
    const vote = votes.get(place.folder) ?? { build: place.build, count: 0 };
    votes.set(place.folder, { ...vote, count: vote.count + 1 });
  }
  const [most] = [...votes].toSorted(
    ([left, one], [right, other]) => other.count - one.count || (left < right ? -1 : 1),
  );
  if (most === undefined) return { kind: 'none' };
  const [folder, { build }] = most;
  if (build) return { kind: 'build', folder };
  const entries = entriesOf(files, changed, folder);
  return entries.length === 0 ? { kind: 'none' } : { kind: 'site', root: folder, entries };
}
