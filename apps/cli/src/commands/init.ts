import { findPreset, workspaceFiles, writeWorkspace } from '@edgar/generator';
import { resolve } from 'node:path';
import { exitCodes, printProblems, type Output } from './terminal';

/** What `edgar init` was asked to do. */
export interface InitOptions {
  readonly folder: string;
  readonly preset: string;
  readonly force: boolean;
}

/**
 * Creates a workspace from a preset.
 * @param options The folder, the preset and whether to write over a workspace.
 * @param output Where to write.
 * @returns The exit code.
 */
export async function init(options: InitOptions, output: Output): Promise<number> {
  const preset = await findPreset(options.preset);
  if (!preset.ok) {
    printProblems(preset.error, output);
    return exitCodes.usage;
  }
  const root = resolve(options.folder);
  const written = await writeWorkspace(root, workspaceFiles(preset.value), {
    force: options.force,
  });
  if (!written.ok) {
    printProblems(written.error, output);
    return exitCodes.failed;
  }
  output.print(
    `Created the ${preset.value.workspace} workspace in ${root} (${written.value.length} files):`,
  );
  for (const path of written.value) output.print(`  ${path}`);
  output.print('');
  output.print(
    `Next: fill in .env (it already holds the generated application database password), then run \`edgar doctor ${options.folder}\`.`,
  );
  return exitCodes.ok;
}
