import { ok } from '@edgar/core';
import { fileURLToPath } from 'node:url';
import { buildRelease } from './build/assemble';
import { buildPackages } from './build/packages';
import { targetOf } from './plan/layout';
import { releaseOf } from './plan/manifest';

/**
 * Builds the release tarball of this checkout, or with `packages` the package tarballs of the release TAG names, and prints each path, or the problem and its fix.
 * @returns The exit code.
 */
async function main(): Promise<number> {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const built = process.argv[2] === 'packages' ? await packagesOf(root) : await binariesOf(root);
  if (!built.ok) {
    console.error(`${built.error.message}\nfix: ${built.error.fix}`);
    return 1;
  }
  console.log(built.value.join('\n'));
  return 0;
}

/**
 * Builds the release tarball for the machine this runs on.
 * @param root The repository root.
 * @returns Its path, or the problem.
 */
async function binariesOf(root: string): ReturnType<typeof packagesOf> {
  const target = targetOf(process.platform, process.arch);
  const built = target.ok ? await buildRelease(root, target.value, process.execPath) : target;
  return built.ok ? ok([built.value]) : built;
}

/**
 * Builds the package tarballs of the release the TAG and GITHUB_REPOSITORY variables name.
 * @param root The repository root.
 * @returns Their paths, or the problem.
 */
async function packagesOf(root: string): ReturnType<typeof buildPackages> {
  const release = releaseOf(process.env['TAG'], process.env['GITHUB_REPOSITORY']);
  return release.ok ? buildPackages(root, release.value) : release;
}

process.exitCode = await main();
