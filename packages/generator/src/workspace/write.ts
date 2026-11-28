import {
  describeThrown,
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type Problems,
  type Result,
} from '@edgar/core';
import { lstatSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errors } from '../error';
import type { GeneratedFile } from './files';

/**
 * Finds why one generated file must not be written: a symbolic link on its way under root, or a file already there without force.
 * shortcut: checks before writing, so a link planted between the check and the write is not seen; open each path with no-follow flags if init ever runs in a shared folder.
 * @param root The workspace root.
 * @param path The file's path under root.
 * @param force Whether an existing file may be written over.
 * @param kept Whether an existing file is kept as it is, as a private file is.
 * @returns The problems with this file, empty when it may be written.
 */
function refusals(root: string, path: string, force: boolean, kept: boolean): Problems {
  const parts = path.split('/');
  for (const [index] of parts.entries()) {
    const part = parts.slice(0, index + 1).join('/');
    const found = fromThrowing(
      () => lstatSync(join(root, part), { throwIfNoEntry: false }),
      (thrown) => [
        problem(errors, 'error_workspace_unwritable', {
          path,
          written: 0,
          reason: describeThrown(thrown),
        }),
      ],
    );
    if (!found.ok) return found.error;
    if (found.value === undefined) return [];
    if (found.value.isSymbolicLink())
      return [problem(errors, 'error_workspace_link', { path: part })];
    if (index === parts.length - 1 && !force && !kept) {
      return [problem(errors, 'error_workspace_exists', { root, path })];
    }
  }
  return [];
}

/**
 * Writes the files under `root`; refuses, before writing anything, a symbolic link on the way to any file, and any existing file unless `force`; an existing private file is kept, even with `force`.
 * @param root The workspace root.
 * @param files The files to write.
 * @param options Whether to write over existing files.
 * @returns The paths written, or every refusal, or the first file that could not be written.
 */
export async function writeWorkspace(
  root: string,
  files: readonly GeneratedFile[],
  options: { readonly force: boolean },
): Promise<Result<readonly string[], Problems>> {
  const refused = files.flatMap((file) =>
    refusals(root, file.path, options.force, file.private === true),
  );
  if (refused.length > 0) return err(refused);
  const written: string[] = [];
  for (const file of files) {
    const target = join(root, file.path);
    if (file.private === true && (await Bun.file(target).exists())) continue;
    const result = await fromPromise(
      async () => {
        await mkdir(dirname(target), { recursive: true });
        await (file.private === true
          ? writeFile(target, file.content, { mode: 0o600, flag: 'wx' })
          : Bun.write(target, file.content));
      },
      (thrown) => [
        problem(errors, 'error_workspace_unwritable', {
          path: file.path,
          written: written.length,
          reason: describeThrown(thrown),
        }),
      ],
    );
    if (!result.ok) return result;
    written.push(file.path);
  }
  return ok(written);
}
