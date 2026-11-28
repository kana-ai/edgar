import type { Environment } from '@edgar/core';
import { formatReport, runDoctor } from '@edgar/doctor';
import { resolveHostModule } from '@edgar/extensions';
import { resolve } from 'node:path';
import { exitCodes, type Output } from './terminal';

/**
 * Checks a workspace and prints the report.
 * @param folder The workspace folder.
 * @param environment The process's variables.
 * @param output Where to write.
 * @returns The exit code.
 */
export async function doctor(
  folder: string,
  environment: Environment,
  output: Output,
): Promise<number> {
  const result = await runDoctor(resolve(folder), environment, resolveHostModule);
  output.print(formatReport(result));
  return result.ok ? exitCodes.ok : exitCodes.failed;
}
