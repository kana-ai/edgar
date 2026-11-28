import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { join } from 'node:path';
import { errors } from '../error';

/** The machines a release runs on. */
export type Target = 'linux-x64' | 'linux-arm64';

/** One command the builder runs. */
export interface Step {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly environment?: Readonly<Record<string, string>>;
}

/** One folder or file the release copies from the repository. */
export interface Copy {
  readonly from: string;
  readonly to: string;
  readonly optional?: true;
}

/**
 * Picks the release target from the machine that builds it, since the web server's native modules follow that machine.
 * @param platform The build machine's platform.
 * @param arch The build machine's processor.
 * @returns The target, or `error_release_platform`.
 */
export function targetOf(platform: string, arch: string): Result<Target, Problem> {
  if (platform === 'linux' && arch === 'x64') return ok('linux-x64');
  if (platform === 'linux' && arch === 'arm64') return ok('linux-arm64');
  return err(problem(errors, 'error_release_platform', { platform, arch }));
}

/**
 * Names the release: the commit, marked dirty when the checkout has changes, so a deploy refuses it.
 * @param commit The short commit id.
 * @param status The output of `git status --porcelain`.
 * @returns The version written to VERSION and the tarball's name.
 */
export function versionOf(commit: string, status: string): string {
  return status.trim() === '' ? commit.trim() : `${commit.trim()}-dirty`;
}

/**
 * Names the tarball.
 * @param version The release version.
 * @param target The target.
 * @returns The file name, such as `edgar-1a2b3c4-linux-x64.tgz`.
 */
export function tarballName(version: string, target: Target): string {
  return `edgar-${version}-${target}.tgz`;
}

/**
 * Lists the commands that build the two binaries and the web server.
 * @param root The repository root.
 * @param stage The folder the release is assembled in.
 * @param target The target.
 * @param bun The bun executable that runs the builder.
 * @returns The commands, in order.
 */
export function buildSteps(
  root: string,
  stage: string,
  target: Target,
  bun: string,
): readonly Step[] {
  const compile = (entry: string, name: string): Step => ({
    argv: [
      bun,
      'build',
      '--compile',
      `--target=bun-${target}`,
      entry,
      '--outfile',
      join(stage, 'bin', name),
    ],
    cwd: root,
  });
  return [
    compile('apps/cli/src/main.ts', 'edgar'),
    compile('apps/edgard/src/main.ts', 'edgard'),
    {
      argv: [bun, 'run', 'build'],
      cwd: join(root, 'apps/web'),
      environment: { NEXT_TELEMETRY_DISABLED: '1' },
    },
  ];
}

/**
 * Lists what the release copies: the standalone web server with its static files and public folder, the host files and Edgar's built-in skills.
 * @param root The repository root.
 * @param stage The folder the release is assembled in.
 * @returns The copies, in order.
 */
export function copiesOf(root: string, stage: string): readonly Copy[] {
  const web = join(root, 'apps/web');
  return [
    { from: join(web, '.next/standalone'), to: join(stage, 'web') },
    { from: join(web, '.next/static'), to: join(stage, 'web/apps/web/.next/static') },
    { from: join(web, 'public'), to: join(stage, 'web/apps/web/public'), optional: true },
    { from: join(root, 'packages/runtime/host'), to: join(stage, 'host') },
    { from: join(root, 'skills'), to: join(stage, 'skills') },
  ];
}
