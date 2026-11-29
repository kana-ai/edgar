import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import { scriptsFolder } from '@edgar/runtime';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';

/** The most bytes the scripts of a workspace may hold together, so a stray build output is never copied before every check. */
const scriptsCap = 16 * 1024 ** 2;

/** The mode of each copied script and of their folder: read and run by every user, written by none. */
const readOnly = 0o555;

/**
 * Lists the scripts of a workspace folder: its top-level regular files whose names do not start with a dot, so links, folders and dotfiles such as .env stay behind.
 * @param source The workspace scripts folder.
 * @returns The script names, or why the folder is not a real one, cannot be read, or holds too much.
 */
async function scriptsOf(source: string): Promise<Result<readonly string[], Problem>> {
  const unreadable = (reason: string) =>
    err(problem(errors, 'error_check_scripts_unreadable', { folder: source, reason }));
  const folder = await fromPromise(() => lstat(source), describeThrown);
  if (!folder.ok) return unreadable(folder.error);
  if (!folder.value.isDirectory()) return unreadable('it is not a real folder');
  const listed = await fromPromise(async () => {
    const entries = await readdir(source, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => entry.name);
    let bytes = 0;
    for (const name of names) bytes += (await lstat(join(source, name))).size;
    return { names, bytes };
  }, describeThrown);
  if (!listed.ok) return unreadable(listed.error);
  const { names, bytes } = listed.value;
  return bytes > scriptsCap
    ? err(
        problem(errors, 'error_check_scripts_too_large', {
          folder: source,
          bytes,
          limit: scriptsCap,
        }),
      )
    : ok(names);
}

/**
 * Copies the workspace scripts into the slot's scripts folder as edgard, replacing the last copy whole: each script mode 0555 in a folder of mode 0555, inside the slot's git folder, which every unit sees read-only. The workspace folder itself never reaches a unit.
 * shortcut: a script swapped for a link between the listing and the copy is copied through the link; the workspace folder is the operator's own, so open each script with no-follow flags if it is ever shared.
 * @param source The workspace scripts folder.
 * @param slot The slot.
 * @returns Nothing, or `error_check_scripts_unreadable` or `error_check_scripts_too_large`.
 */
export async function placeScripts(source: string, slot: string): Promise<Result<void, Problem>> {
  const scripts = await scriptsOf(source);
  if (!scripts.ok) return scripts;
  const target = scriptsFolder(slot);
  const found = await fromPromise(() => lstat(target), describeThrown);
  const placed = await fromPromise(async () => {
    if (found.ok && found.value.isDirectory()) await chmod(target, 0o700);
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { mode: 0o700 });
    for (const name of scripts.value) {
      await copyFile(join(source, name), join(target, name), constants.COPYFILE_EXCL);
      await chmod(join(target, name), readOnly);
    }
    await chmod(target, readOnly);
  }, describeThrown);
  return placed.ok
    ? ok(undefined)
    : err(
        problem(errors, 'error_check_scripts_unreadable', { folder: source, reason: placed.error }),
      );
}
