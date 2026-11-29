import type { CardPorts } from '@edgar/agents';
import { describeThrown, err, fromPromise, inside, ok, problem } from '@edgar/core';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errors } from '../error';

/** The folder in a run's folder that holds one folder of evidence files per provider's mount. */
const evidenceFolder = 'evidence';

/**
 * Builds the port that keeps a provider's evidence files in the run's folder, under `evidence/<mount>/`; each call replaces what an earlier try wrote there, and a name that would leave that folder is refused.
 * @param runsRoot The runs folder.
 * @returns The port.
 */
export function keepOf(runsRoot: string): CardPorts['keep'] {
  return async (context, mount, files) => {
    const folder = join(runsRoot, context.runId, evidenceFolder, mount);
    const unwritable = (reason: string) =>
      err(problem(errors, 'error_evidence_unwritable', { mount, run: context.runId, reason }));
    const outside = files.find((entry) => !inside(folder, entry.name));
    if (
      !inside(join(runsRoot, context.runId), join(evidenceFolder, mount)) ||
      outside !== undefined
    )
      return unwritable('a file name leaves its folder');
    const written = await fromPromise(async () => {
      await rm(folder, { recursive: true, force: true });
      await mkdir(folder, { recursive: true });
      for (const entry of files)
        await writeFile(join(folder, entry.name), entry.contents, { mode: 0o640 });
    }, describeThrown);
    return written.ok ? ok(undefined) : unwritable(written.error);
  };
}
