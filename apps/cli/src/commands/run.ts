import type { Environment } from '@edgar/core';
import { startDemo } from '@edgar/engine';
import { openWorkspaceDatabase } from './database';
import { exitCodes, printProblems, type Output } from './terminal';

/**
 * Starts a run of the built-in demo workflow and prints its id.
 * @param options The workspace folder, and how long the demo's remote step holds after its effect.
 * @param environment The process's variables.
 * @param output Where to write.
 * @returns The exit code.
 */
export async function runDemo(
  options: { readonly folder: string; readonly holdSeconds: number },
  environment: Environment,
  output: Output,
): Promise<number> {
  const database = await openWorkspaceDatabase(options.folder, environment);
  if (!database.ok) {
    printProblems(database.error, output);
    return exitCodes.failed;
  }
  const started = await startDemo(database.value, {
    holdSeconds: options.holdSeconds,
    release: environment['EDGAR_RELEASE'] ?? 'development',
  });
  await database.value.destroy();
  if (!started.ok) {
    printProblems([started.error], output);
    return exitCodes.failed;
  }
  output.print(`${started.value}\nfollow it with: edgar events ${started.value}`);
  return exitCodes.ok;
}
