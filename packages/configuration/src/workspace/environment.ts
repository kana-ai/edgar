import type { Environment } from '@edgar/core';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

/**
 * Reads the workspace's `.env` with the standard dotenv rules; variables already in the process win.
 * @param root The workspace root.
 * @param processEnvironment The process's own variables.
 * @returns The merged variables.
 */
export async function readWorkspaceEnvironment(
  root: string,
  processEnvironment: Environment,
): Promise<Environment> {
  const handle = Bun.file(join(root, '.env'));
  const file = (await handle.exists()) ? parseEnv(await handle.text()) : {};
  return { ...file, ...processEnvironment };
}
