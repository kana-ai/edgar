import { fileURLToPath } from 'node:url';
import { buildRelease } from './build/assemble';
import { targetOf } from './plan/layout';

/**
 * Builds the release tarball of this checkout and prints its path, or the problem and its fix.
 * @returns The exit code.
 */
async function main(): Promise<number> {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const target = targetOf(process.platform, process.arch);
  const built = target.ok ? await buildRelease(root, target.value, process.execPath) : target;
  if (!built.ok) {
    console.error(`${built.error.message}\nfix: ${built.error.fix}`);
    return 1;
  }
  console.log(built.value);
  return 0;
}

process.exitCode = await main();
