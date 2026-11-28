import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problems,
  type Result,
} from '@edgar/core';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';

/** One definition file read from `<kind>/<folder>/<FILE>.md`. */
export interface Entry {
  readonly folder: string;
  readonly file: string;
  readonly text: string;
}

/**
 * Tells whether a thrown file-system error means the path does not exist.
 * @param thrown What was thrown.
 * @returns True for ENOENT.
 */
function isMissing(thrown: unknown): boolean {
  return thrown instanceof Error && 'code' in thrown && thrown.code === 'ENOENT';
}

/**
 * Lists the sub-folders of a workspace folder, refusing symbolic links; a missing folder lists nothing.
 * @param root The workspace root.
 * @param folder The folder under the root, such as agents.
 * @returns The sorted sub-folder names, or the problems.
 */
async function listFolders(
  root: string,
  folder: string,
): Promise<Result<readonly string[], Problems>> {
  const unreadable = (thrown: unknown): Problems => [
    problem(errors, 'error_definition_unreadable', {
      file: folder,
      reason: describeThrown(thrown),
    }),
  ];
  const stats = await fromPromise(
    () => lstat(join(root, folder)),
    (thrown) => thrown,
  );
  if (!stats.ok) return isMissing(stats.error) ? ok([]) : err(unreadable(stats.error));
  if (stats.value.isSymbolicLink())
    return err([problem(errors, 'error_definition_symlink', { file: folder })]);
  const listed = await fromPromise(
    () => readdir(join(root, folder), { withFileTypes: true }),
    unreadable,
  );
  if (!listed.ok) return listed;
  const links = listed.value
    .filter((entry) => entry.isSymbolicLink())
    .map((entry) =>
      problem(errors, 'error_definition_symlink', { file: `${folder}/${entry.name}` }),
    );
  if (links.length > 0) return err(links);
  return ok(
    listed.value
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted(),
  );
}

/**
 * Reads one definition file, refusing a symbolic link or anything that is not a regular file.
 * @param root The workspace root.
 * @param folder The definition's folder under the root, such as agents/assistant.
 * @param expected The file's name, such as AGENT.md.
 * @returns The file's text, or the problem.
 */
export async function readDefinition(
  root: string,
  folder: string,
  expected: string,
): Promise<Result<string, Problems>> {
  const file = `${folder}/${expected}`;
  const path = join(root, file);
  const unreadable = (thrown: unknown): Problems => [
    problem(errors, 'error_definition_unreadable', { file, reason: describeThrown(thrown) }),
  ];
  const stats = await fromPromise(
    () => lstat(path),
    (thrown) => thrown,
  );
  if (!stats.ok) {
    return err(
      isMissing(stats.error)
        ? [problem(errors, 'error_definition_missing', { folder, expected })]
        : unreadable(stats.error),
    );
  }
  if (stats.value.isSymbolicLink())
    return err([problem(errors, 'error_definition_symlink', { file })]);
  if (!stats.value.isFile()) return err(unreadable('not a regular file'));
  return fromPromise(() => Bun.file(path).text(), unreadable);
}

/**
 * Reads every `<kind>/<folder>/<expected>` of a workspace, in folder order.
 * @param root The workspace root.
 * @param kind The folder that holds the definitions, such as agents.
 * @param expected The file each definition folder holds, such as AGENT.md.
 * @returns The files, or every problem found.
 */
export async function readDefinitions(
  root: string,
  kind: string,
  expected: string,
): Promise<Result<readonly Entry[], Problems>> {
  const folders = await listFolders(root, kind);
  if (!folders.ok) return folders;
  const entries: Entry[] = [];
  const problems: Problems[number][] = [];
  for (const folder of folders.value) {
    const text = await readDefinition(root, `${kind}/${folder}`, expected);
    if (text.ok) entries.push({ folder, file: `${kind}/${folder}/${expected}`, text: text.value });
    else problems.push(...text.error);
  }
  return problems.length > 0 ? err(problems) : ok(entries);
}
