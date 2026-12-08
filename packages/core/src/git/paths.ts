import { posix } from 'node:path';
import { err, ok, type Result } from '../result/value';
import { normalised } from './inside';

/** The paths a checkout recorded before its checks ran; a list of paths only, so "everything" cannot be said. */
export interface RecordedPaths {
  readonly root: string;
  readonly paths: readonly string[];
}

/**
 * Keeps the changed paths that were recorded before the checks ran, so a commit stages those and nothing a check wrote; give the result to git as literal pathspecs after `--`.
 * @param recorded The checkout and the paths recorded in it.
 * @param changed The paths git reports as changed now.
 * @returns The changed paths, normalised, or every changed path that was not recorded or does not stay inside the checkout.
 */
export function recordedPaths(
  recorded: RecordedPaths,
  changed: readonly string[],
): Result<readonly string[], readonly string[]> {
  const known = new Set(recorded.paths.map((path) => normalised(recorded.root, path)));
  const kept = changed.map((path) => normalised(recorded.root, path));
  const refused = changed.filter((_path, index) => {
    const path = kept[index];
    return path === undefined || !known.has(path);
  });
  if (refused.length > 0) return err(refused);
  return ok(kept.filter((path) => path !== undefined));
}

/**
 * Lists the paths a project's path globs match, such as its protected globs, which the pull request names for the person who merges, or its never_edit globs, which no change touches.
 * @param root The checkout's folder.
 * @param globs The globs, relative to the checkout, as `Bun.Glob` reads them.
 * @param paths The paths, relative to the checkout or absolute inside it.
 * @returns Each matched path relative to the checkout, in order; a path outside the checkout matches nothing.
 */
export function protectedPaths(
  root: string,
  globs: readonly string[],
  paths: readonly string[],
): readonly string[] {
  if (globs.length === 0) return [];
  const matchers = globs.map((glob) => new Bun.Glob(glob));
  const base = posix.resolve('/', root);
  return paths.flatMap((path) => {
    const relative = normalised(base, posix.isAbsolute(path) ? posix.relative(base, path) : path);
    return relative !== undefined && matchers.some((matcher) => matcher.match(relative))
      ? [relative]
      : [];
  });
}
