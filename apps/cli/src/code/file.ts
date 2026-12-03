import { describeThrown, err, fromPromise, ok, type Result } from '@edgar/core';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

/** The largest file the command reads, in bytes. */
export const sizeLimit = 5 * 1024 * 1024;

/** A file read under the root: its path relative to the root, and its text. */
export interface Read {
  readonly path: string;
  readonly text: string;
}

/**
 * Reads a text file only when its real path, symlinks resolved, is inside the root's real path and it is at most 5 MB.
 * @param root The folder the command may read under.
 * @param file The file, relative to the root or absolute.
 * @returns The file, or why it was refused, in one line.
 */
export async function readConfined(root: string, file: string): Promise<Result<Read, string>> {
  const base = await fromPromise(() => realpath(root), describeThrown);
  if (!base.ok) return err(`the root folder ${root} cannot be read`);
  const real = await fromPromise(() => realpath(resolve(base.value, file)), describeThrown);
  if (!real.ok) return err(`${file} does not exist under ${base.value}`);
  const path = relative(base.value, real.value);
  if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path))
    return err(`${file} is outside ${base.value}; only files under it can be read`);
  const facts = await fromPromise(() => stat(real.value), describeThrown);
  if (!facts.ok || !facts.value.isFile()) return err(`${file} is not a file`);
  if (facts.value.size > sizeLimit)
    return err(`${path} is over ${sizeLimit / 1024 / 1024} MB; read it with grep instead`);
  const text = await fromPromise(() => Bun.file(real.value).text(), describeThrown);
  return text.ok ? ok({ path, text: text.value }) : err(`${path} cannot be read`);
}
