import { err, inside, ok, problem, type Problem, type Result } from '@edgar/core';
import { readWithin, redactor, type FileWithin } from '@edgar/runtime';
import { join } from 'node:path';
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
 * Reads the start of a file in a run's folder, never through a link, so a link never leads out.
 * @param files Where the run files live.
 * @param runId The run, a checked uuid.
 * @param path The file's path inside the run folder.
 * @param limit The most bytes read.
 * @returns The file's start and whether it goes on, undefined when it does not exist, or why it cannot be read.
 */
async function runFileOf(
  files: RunFiles,
  runId: string,
  path: string,
  limit: number,
): Promise<Result<FileWithin | undefined, Problem>> {
  if (files.runsRoot === undefined) return err(problem(errors, 'error_runs_root_unset'));
  const named = { run: runId, file: path.slice(0, 200) };
  if (!inside(runId, path)) return err(problem(errors, 'error_path_outside', named));
  const read = await readWithin(files.runsRoot, join(runId, path), limit);
  if (read.ok) return ok(read.value ?? undefined);
  const outside = read.error.code === 'error_path_outside';
  return err(problem(errors, outside ? 'error_path_outside' : 'error_run_file_unreadable', named));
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
  const found = await runFileOf(files, runId, path, limit);
  if (!found.ok) return found;
  return ok(found.value === undefined || found.value.truncated ? undefined : found.value.bytes);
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
  const found = await runFileOf(files, runId, path, limit);
  if (!found.ok || found.value === undefined) return found.ok ? ok(undefined) : found;
  const text = new TextDecoder().decode(found.value.bytes);
  return ok({ text, truncated: found.value.truncated });
}
