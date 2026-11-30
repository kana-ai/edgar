import { posix } from 'node:path';

/**
 * Tells whether a path segment names the .git folder, ignoring case and the trailing dots and spaces some file systems drop.
 * @param segment One segment of a path.
 * @returns True for .git in any spelling a file system may resolve to it.
 */
function namesGit(segment: string): boolean {
  return /^\.git[. ]*$/i.test(segment);
}

/**
 * Normalises a path relative to a checkout the way Linux reads it, after checking it the way Windows would read it too, so a backslash can neither hide an escape nor reach .git.
 * @param root The checkout's folder.
 * @param path The path, relative to the checkout.
 * @returns The normalised relative path, or undefined when it is empty, absolute, names a drive, holds a NUL, leaves the checkout, is the checkout itself, or touches .git, with a backslash read as a separator or as part of a name.
 */
export function normalised(root: string, path: string): string | undefined {
  if (path.length === 0 || path.includes('\0')) return undefined;
  if (separatedOf(root, path) === undefined) return undefined;
  const kept = relativeOf(root, path);
  return kept === undefined || separatedOf(root, kept) === undefined ? undefined : kept;
}

/**
 * Normalises a path relative to a checkout with a backslash read as a separator, as Windows reads it.
 * @param root The checkout's folder.
 * @param path The path, relative to the checkout.
 * @returns The normalised relative path, or undefined as `relativeOf` says.
 */
function separatedOf(root: string, path: string): string | undefined {
  return relativeOf(root, path.replaceAll('\\', '/'));
}

/**
 * Normalises a path relative to a checkout with POSIX rules.
 * @param root The checkout's folder.
 * @param path The path, relative to the checkout.
 * @returns The normalised relative path, or undefined when it is absolute, names a drive, leaves the checkout, is the checkout itself, or touches .git.
 */
function relativeOf(root: string, path: string): string | undefined {
  if (posix.isAbsolute(path) || /^[A-Za-z]:/.test(path)) return undefined;
  const base = posix.resolve('/', root);
  const relative = posix.relative(base, posix.resolve(base, path));
  if (relative === '' || relative === '..' || relative.startsWith('../')) return undefined;
  if (/^[A-Za-z]:/.test(relative)) return undefined;
  return relative.split('/').some(namesGit) ? undefined : relative;
}

/**
 * Tells whether a path stays inside a checkout and out of its .git folder.
 * @param root The checkout's folder.
 * @param path The path, relative to the checkout.
 * @returns True when the path is relative, has no NUL, stays inside the root after normalising, and has no .git segment.
 */
export function inside(root: string, path: string): boolean {
  return normalised(root, path) !== undefined;
}
