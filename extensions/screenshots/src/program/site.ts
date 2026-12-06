import type { Found } from './shapes';

/** The most pages a look starts from, and the most it looks at. */
export const pageLimit = 40;

/** A page, a template a server fills, or a file only a page is made of. */
const pageFile =
  /(?:\.(?:html?|css|scss|sass|less|styl|pcss|postcss|jsx|tsx|vue|svelte|astro|mdx|hbs|handlebars|ejs|pug|jade|njk|nunjucks|liquid|erb|haml|slim|twig|mustache|jinja2?|j2|gohtml|tmpl|cshtml|razor|heex|leex|eex|jsp)|\.blade\.php)$/i;

/** The settings of a framework, a build tool or a story book, which a page may be made of and which mark a folder of pages. */
const frameworkFile =
  /(?:^|\/)(?:(?:vite|next|nuxt|astro|svelte|remix|gatsby|webpack|rollup|rspack|tailwind|postcss|quasar|vue)\.config\.[cm]?[jt]s|angular\.json|\.storybook(?:\/[^/]+)?)$/i;

/** The settings of a package, its compiler or its design tokens, which a page may be made of as much as a program with none. */
const settingFile =
  /(?:^|\/)(?:package\.json|tsconfig(?:\.[\w-]+)?\.json|[\w.-]*tokens?\.json|tokens\/[^/]+\.json)$/i;

/** A file a page may be made of, which a program with no page has too. */
const partFile = /\.(?:m?js|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf)$/i;

/** A script, which draws a page only below a folder of pages. */
const scriptFile = /\.(?:m?ts|m?js)$/i;

/** A file a browser opens as a page. */
const htmlFile = /\.html?$/i;

/**
 * Says what a file does for a page, by its name.
 * @param path The file.
 * @returns `page` when only a page is made of it, `part` when a page may be, `script` when one that is built may be, `none` otherwise.
 */
export function drawn(path: string): 'page' | 'part' | 'script' | 'none' {
  if (pageFile.test(path)) return 'page';
  if (partFile.test(path) || frameworkFile.test(path) || settingFile.test(path)) return 'part';
  return scriptFile.test(path) ? 'script' : 'none';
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
 * Tells whether a file is only the settings of a package, its compiler or its design tokens, which alone say too little to tell a reader there is no picture.
 * @param path The file.
 * @returns True when it is.
 */
export function bare(path: string): boolean {
  return settingFile.test(path);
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
 * Finds what one changed file calls for: the built folder it is in, the topmost folder with an index page over it, or the top of the repository for a page with neither.
 * @param files The files of the copy.
 * @param built The folders that build their pages.
 * @param path The changed file.
 * @returns The folder and whether it is built, or undefined when the file draws nothing.
 */
function placeOf(
  files: ReadonlySet<string>,
  built: ReadonlySet<string>,
  path: string,
): { readonly folder: string; readonly build: boolean } | undefined {
  const does = drawn(path);
  if (does === 'none') return undefined;
  const folders = foldersOf(path);
  const builder = folders.findLast((folder) => built.has(folder));
  if (builder !== undefined)
    return reaches(files, builder, path) ? { folder: builder, build: true } : undefined;
  if (does === 'script') return undefined;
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
 * @returns What was found.
 */
export function siteOf(
  files: readonly string[],
  changed: readonly string[],
  builds: readonly string[],
): Found {
  const known = new Set(files);
  const built = new Set(builds);
  const votes = new Map<string, { build: boolean; count: number }>();
  for (const path of changed) {
    const place = placeOf(known, built, path);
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
