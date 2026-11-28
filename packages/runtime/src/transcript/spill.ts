import { fromPromise, problem, type Problem, type Result } from '@edgar/core';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';

/** The largest tool output kept in the transcript, in bytes; a larger one spills to a file. */
export const spillLimit = 32_768;

/** A spilled output: its path under the run folder, its hash and size. */
export interface Spilled {
  readonly path: string;
  readonly sha256: Buffer;
  readonly bytes: number;
}

/** An output kept in the transcript, or spilled to a file. */
export type Kept = { readonly inline: string } | { readonly spilled: Spilled };

/**
 * Keeps an output inline up to the limit, or writes it to `artifacts/<sha256>` under the run folder; the same content always lands on the same path.
 * @param runFolder The run's folder.
 * @param output The redacted output.
 * @returns The inline text or the spilled file.
 */
export async function spillOutput(
  runFolder: string,
  output: string,
): Promise<Result<Kept, Problem>> {
  const content = Buffer.from(output);
  if (content.byteLength <= spillLimit) return { ok: true, value: { inline: output } };
  const sha256 = Buffer.from(new Bun.CryptoHasher('sha256').update(content).digest());
  const path = `artifacts/${sha256.toString('hex')}`;
  const folder = join(runFolder, 'artifacts');
  const written = await fromPromise(
    async () => {
      await mkdir(folder, { recursive: true });
      await writeFile(join(runFolder, path), content);
    },
    () => problem(errors, 'error_spill_failed', { folder }),
  );
  if (!written.ok) return written;
  return { ok: true, value: { spilled: { path, sha256, bytes: content.byteLength } } };
}
