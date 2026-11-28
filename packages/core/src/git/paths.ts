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
