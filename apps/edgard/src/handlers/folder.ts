import { err, fromPromise, inside, ok, problem, type Problem, type Result } from '@edgar/core';
import { redactor } from '@edgar/runtime';
import { realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { errors } from '../error';

/** Where the run files live: the runs folder, absent on a server without one. */
export interface RunFiles {
  readonly runsRoot?: string;
}

/** The start of a run file, and whether the file goes on past it. */
export interface RunFile {
  readonly text: string;
  readonly truncated: boolean;
}

const redact = redactor([]);

const cutMark = '\n[cut]';

/**
 * Redacts every known key shape from a text and cuts it to a length, marking the cut in the text.
 * @param text The text.
 * @param limit The most characters kept.
 * @returns The safe text, and whether it was cut.
 */
export function shown(text: string, limit: number): RunFile {
  const safe = String(redact(text));
  if (safe.length <= limit) return { text: safe, truncated: false };
  return { text: `${safe.slice(0, limit - cutMark.length)}${cutMark}`, truncated: true };
}

/**
 * Resolves a path through every link.
 * @param path The path.
 * @returns The real path, undefined when nothing is there, or false when it cannot be resolved.
 */
async function realOf(path: string): Promise<string | undefined | false> {
  const real = await fromPromise(
    () => realpath(path),
    (thrown) =>
      thrown instanceof Error &&
      'code' in thrown &&
      (thrown.code === 'ENOENT' || thrown.code === 'ENOTDIR'),
  );
  if (real.ok) return real.value;
  return real.error ? undefined : false;
}

/**
 * Finds a file in a run's folder; the real path must stay under the run folder's real path, so a link never leads out. shortcut: a link swapped in between the check and the read is not seen; open with no-follow flags if other users can write the runs folder.
 * @param files Where the run files live.
 * @param runId The run, a checked uuid.
 * @param path The file's path inside the run folder.
 * @returns The file's real path, undefined when it does not exist, or why it cannot be read.
 */
async function runFileOf(
  files: RunFiles,
  runId: string,
  path: string,
): Promise<Result<string | undefined, Problem>> {
  if (files.runsRoot === undefined) return err(problem(errors, 'error_runs_root_unset'));
  const named = { run: runId, file: path.slice(0, 200) };
  if (!inside(runId, path)) return err(problem(errors, 'error_path_outside', named));
  const unreadable = err(problem(errors, 'error_run_file_unreadable', named));
  const folder = await realOf(join(files.runsRoot, runId));
  if (folder === false) return unreadable;
  if (folder === undefined) return ok(undefined);
  const target = await realOf(join(folder, path));
  if (target === false) return unreadable;
  if (target === undefined) return ok(undefined);
  if (!target.startsWith(folder + sep)) return err(problem(errors, 'error_path_outside', named));
  return ok(target);
}

/**
 * Reads the bytes of a file in a run's folder, which must stay inside it.
 * @param files Where the run files live.
 * @param runId The run, a checked uuid.
 * @param path The file's path inside the run folder.
 * @param limit The most bytes the file may hold.
 * @returns The bytes, undefined when the file does not exist or holds more, or why it cannot be read.
 */
export async function readRunBytes(
  files: RunFiles,
  runId: string,
  path: string,
  limit: number,
): Promise<Result<Uint8Array | undefined, Problem>> {
  const target = await runFileOf(files, runId, path);
  if (!target.ok || target.value === undefined) return target.ok ? ok(undefined) : target;
  const blob = Bun.file(target.value);
  const named = { run: runId, file: path.slice(0, 200) };
  return fromPromise(
    () => (blob.size > limit ? Promise.resolve(undefined) : blob.bytes()),
    () => problem(errors, 'error_run_file_unreadable', named),
  );
}

/**
 * Reads the start of a file in a run's folder, which must stay inside it.
 * @param files Where the run files live.
 * @param runId The run, a checked uuid.
 * @param path The file's path inside the run folder.
 * @param limit The most bytes read.
 * @returns The file's start, undefined when it does not exist, or why it cannot be read.
 */
export async function readRunFile(
  files: RunFiles,
  runId: string,
  path: string,
  limit: number,
): Promise<Result<RunFile | undefined, Problem>> {
  const found = await runFileOf(files, runId, path);
  if (!found.ok || found.value === undefined) return found.ok ? ok(undefined) : found;
  const target = found.value;
  const named = { run: runId, file: path.slice(0, 200) };
  const read = await fromPromise(
    async () => {
      const blob = Bun.file(target);
      return { size: blob.size, text: await blob.slice(0, limit).text() };
    },
    () => problem(errors, 'error_run_file_unreadable', named),
  );
  if (!read.ok) return read;
  return ok({ text: read.value.text, truncated: read.value.size > limit });
}
