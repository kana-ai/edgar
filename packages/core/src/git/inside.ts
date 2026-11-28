import { posix } from 'node:path';

/**
 * Tells whether a path segment names the .git folder, ignoring case and the trailing dots and spaces some file systems drop.
 * @param segment One segment of a path.
 * @returns True for .git in any spelling a file system may resolve to it.
 */
function namesGit(segment: string): boolean {
  return segment.replace(/[. ]+$/, '').toLowerCase() === '.git';
}

/**
 * Normalises a path relative to a checkout, treating a backslash as a separator too.
 * @param root The checkout's folder.
 * @param path The path, relative to the checkout.
 * @returns The normalised relative path, or undefined when it is empty, absolute, holds a NUL, leaves the checkout, is the checkout itself, or touches .git.
 */
export function normalised(root: string, path: string): string | undefined {
  const unified = path.replaceAll('\\', '/');
  if (unified.length === 0 || unified.includes('\0')) return undefined;
  if (posix.isAbsolute(unified) || /^[A-Za-z]:/.test(unified)) return undefined;
  const base = posix.resolve('/', root);
  const relative = posix.relative(base, posix.resolve(base, unified));
  if (relative === '' || relative === '..' || relative.startsWith('../')) return undefined;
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
