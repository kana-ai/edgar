import {
  describeThrown,
  err,
  fromPromise,
  normalised,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readlink, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { errors } from '../error';

/** A file read inside a folder: its first bytes, at most the limit asked for, and whether it holds more. */
export interface FileWithin {
  readonly bytes: Uint8Array;
  readonly truncated: boolean;
}

/** What a failed file call threw: its system code, when it has one, and its message. */
interface Thrown {
  readonly code: string | undefined;
  readonly reason: string;
}

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const writeFlags =
  constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * Keeps the system code and the message of what a file call threw.
 * @param thrown What was thrown.
 * @returns Its code and message.
 */
function thrownOf(thrown: unknown): Thrown {
  const code =
    thrown instanceof Error && 'code' in thrown && typeof thrown.code === 'string'
      ? thrown.code
      : undefined;
  return { code, reason: describeThrown(thrown) };
}

/**
 * Makes the failure of a path that leads out of its folder, through a link or a parent, or is not a regular file.
 * @param path The path asked for.
 * @returns The failure.
 */
function outsideOf(path: string): Result<never, Problem> {
  return err(problem(errors, 'error_path_outside', { path }));
}

/**
 * Makes the failure of a file that could not be reached for another reason.
 * @param path The path asked for.
 * @param reason Why.
 * @returns The failure.
 */
function unreadableOf(path: string, reason: string): Result<never, Problem> {
  return err(problem(errors, 'error_path_unreadable', { path, reason }));
}

/**
 * Finds where a path lands under the real location of its folder, refusing one that leaves the folder or touches .git by its words alone; the path is placed by its checked, normalised words, so a link as the folder cannot move it outside.
 * @param root The folder.
 * @param path The path, relative to the folder.
 * @returns The folder's real location and the absolute path under it, or the failure.
 */
async function located(
  root: string,
  path: string,
): Promise<Result<{ readonly base: string; readonly full: string }, Problem>> {
  const kept = normalised(root, path);
  if (kept === undefined) return outsideOf(path);
  const base = await fromPromise(() => realpath(root), thrownOf);
  if (!base.ok) return unreadableOf(path, base.error.reason);
  return ok({ base: base.value, full: resolve(base.value, kept) });
}

/**
 * Opens a file with no-follow flags, so a link as its last part is refused, and never blocks on a pipe.
 * @param full The absolute path.
 * @param path The path asked for, for the failure.
 * @param flags The open flags.
 * @returns The handle, null when nothing is there, or the failure.
 */
async function opened(
  full: string,
  path: string,
  flags: number,
): Promise<Result<FileHandle | null, Problem>> {
  const handle = await fromPromise(() => open(full, flags), thrownOf);
  if (handle.ok) return handle;
  const { code, reason } = handle.error;
  if (code === 'ENOENT' || code === 'ENOTDIR') return ok(null);
  return code === 'ELOOP' ? outsideOf(path) : unreadableOf(path, reason);
}

/**
 * Tells whether an open file is a regular file with one name, at exactly the path checked, with no link anywhere on its way; on Linux the kernel names the open file, so a folder swapped for a link around the open is seen, and a file it cannot name is refused.
 * shortcut: off Linux the open file is compared with the path's file by device and inode, which a link swapped in at that moment can pass; edgard runs sessions on Linux only.
 * @param handle The open file.
 * @param full The absolute path it was opened at.
 * @returns The file's facts, or undefined when it is not a regular file at that path.
 */
async function checked(handle: FileHandle, full: string): Promise<Stats | undefined> {
  const held = await handle.stat();
  if (!held.isFile() || held.nlink !== 1) return undefined;
  if (process.platform === 'linux') {
    const named = await fromPromise(() => readlink(`/proc/self/fd/${String(handle.fd)}`), thrownOf);
    return named.ok && named.value === full ? held : undefined;
  }
  const real = await realpath(full);
  const found = await lstat(full);
  return real === full && found.dev === held.dev && found.ino === held.ino ? held : undefined;
}

/**
 * Reads the start of a checked file.
 * @param handle The open file.
 * @param full The absolute path it was opened at.
 * @param limit The most bytes read.
 * @returns The bytes and whether the file holds more than the limit, or undefined when the file is not the regular file at that path.
 */
async function contentsOf(
  handle: FileHandle,
  full: string,
  limit: number,
): Promise<FileWithin | undefined> {
  const held = await checked(handle, full);
  if (held === undefined) return undefined;
  if (limit === Number.POSITIVE_INFINITY)
    return { bytes: new Uint8Array(await handle.readFile()), truncated: false };
  const kept = Math.min(held.size, limit);
  const buffer = new Uint8Array(kept + 1);
  let filled = 0;
  for (let read = -1; read !== 0 && filled < buffer.length; filled += read)
    read = (await handle.read(buffer, filled, buffer.length - filled, filled)).bytesRead;
  return { bytes: buffer.slice(0, Math.min(filled, kept)), truncated: filled > kept };
}

/**
 * Reads a regular file inside a folder that agents or a repository wrote, never through a link: the path must stay inside by its words, no part of it may be a link, and the file opened must be the one at that path, so a link swapped in meanwhile is refused too.
 * @param root The folder.
 * @param path The path, relative to the folder.
 * @param limit The most bytes read; the whole file without it.
 * @returns The bytes and whether the file holds more, null when nothing is there, `error_path_outside` for a path that leaves the folder, a link or anything but a regular file, or `error_path_unreadable`.
 */
export async function readWithin(
  root: string,
  path: string,
  limit = Number.POSITIVE_INFINITY,
): Promise<Result<FileWithin | null, Problem>> {
  const where = await located(root, path);
  if (!where.ok) return where;
  const { full } = where.value;
  const found = await opened(full, path, readFlags);
  if (!found.ok || found.value === null) return found.ok ? ok(null) : found;
  await using handle = found.value;
  const read = await fromPromise(() => contentsOf(handle, full, limit), thrownOf);
  if (!read.ok) return unreadableOf(path, read.error.reason);
  return read.value === undefined ? outsideOf(path) : ok(read.value);
}

/**
 * Makes the folders on a path's way that do not exist yet, one at a time, refusing a part that is a link or a file.
 * @param base The folder's real location.
 * @param full The absolute path of the file.
 * @returns Whether every folder on the way is a real folder now, or what a folder call threw.
 */
async function foldersTo(base: string, full: string): Promise<Result<boolean, Thrown>> {
  const names = relative(base, dirname(full))
    .split(sep)
    .filter((part) => part !== '');
  for (const [index] of names.entries()) {
    const folder = join(base, ...names.slice(0, index + 1));
    const found = await fromPromise(() => lstat(folder), thrownOf);
    if (found.ok && !found.value.isDirectory()) return ok(false);
    if (!found.ok && found.error.code !== 'ENOENT') return found;
    const made = found.ok ? found : await fromPromise(() => mkdir(folder), thrownOf);
    if (!made.ok) return made;
  }
  return ok(true);
}

/**
 * Writes a regular file inside a folder a repository filled, never through a link: the folders on the way are made one at a time and must be real folders, and the file is emptied only once it is checked to be the one at that path.
 * @param root The folder.
 * @param path The path, relative to the folder.
 * @param bytes The contents.
 * @returns Nothing, `error_path_outside` for a path that leaves the folder or meets a link, or `error_path_unreadable`.
 */
export async function writeWithin(
  root: string,
  path: string,
  bytes: Uint8Array,
): Promise<Result<void, Problem>> {
  const where = await located(root, path);
  if (!where.ok) return where;
  const { base, full } = where.value;
  const ways = await foldersTo(base, full);
  if (!ways.ok) return unreadableOf(path, ways.error.reason);
  if (!ways.value) return outsideOf(path);
  const found = await opened(full, path, writeFlags);
  if (!found.ok) return found;
  if (found.value === null) return unreadableOf(path, 'a folder on the way is gone');
  await using handle = found.value;
  const written = await fromPromise(async () => {
    if ((await checked(handle, full)) === undefined) return false;
    await handle.truncate(0);
    await handle.writeFile(bytes);
    return true;
  }, thrownOf);
  if (!written.ok) return unreadableOf(path, written.error.reason);
  return written.value ? ok(undefined) : outsideOf(path);
}
