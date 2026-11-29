import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import { access, cp, mkdir, readdir, readlink, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { errors } from '../error';
import { forbiddenEntries, type Entry } from '../plan/check';
import { buildSteps, copiesOf, tarballName, versionOf, type Target } from '../plan/layout';
import { readCommand, runStep } from './process';

/**
 * Runs a file-system call, naming what it was doing when it fails.
 * @param action What the call does, for the message.
 * @param run The call.
 * @returns Its value, or `error_release_io`.
 */
export function io<T>(action: string, run: () => Promise<T>): Promise<Result<T, Problem>> {
  return fromPromise(run, (thrown) =>
    problem(errors, 'error_release_io', { action, reason: describeThrown(thrown) }),
  );
}

/**
 * Lists every entry under the assembled release, without following links.
 * @param stage The release folder.
 * @returns The entries.
 */
export async function entriesOf(stage: string): Promise<Result<readonly Entry[], Problem>> {
  return io(`read ${stage}`, async () => {
    const found = await readdir(stage, { recursive: true, withFileTypes: true });
    return Promise.all(
      found.map(async (dirent): Promise<Entry> => {
        const path = relative(stage, join(dirent.parentPath, dirent.name));
        if (dirent.isSymbolicLink()) {
          return { path, kind: 'link', target: await readlink(join(stage, path)) };
        }
        return { path, kind: dirent.isDirectory() ? 'directory' : 'file' };
      }),
    );
  });
}

/**
 * Copies the web server, the host files and the skills into the release folder.
 * @param root The repository root.
 * @param stage The release folder.
 * @returns Nothing, or the problem of the first copy that failed.
 */
async function copyFiles(root: string, stage: string): Promise<Result<void, Problem>> {
  const server = join(root, 'apps/web/.next/standalone/apps/web/server.js');
  if (!(await Bun.file(server).exists())) {
    return err(
      problem(errors, 'error_release_standalone_missing', { path: relative(root, server) }),
    );
  }
  for (const copy of copiesOf(root, stage)) {
    if (copy.optional === true && !(await io('', () => access(copy.from))).ok) continue;
    const copied = await io(`copy ${copy.from}`, () =>
      cp(copy.from, copy.to, { recursive: true, verbatimSymlinks: true }),
    );
    if (!copied.ok) return copied;
  }
  return ok(undefined);
}

/**
 * Reads the version from the checkout: the short commit id, marked dirty when files changed.
 * @param root The repository root.
 * @returns The version.
 */
async function readVersion(root: string): Promise<Result<string, Problem>> {
  const commit = await readCommand(['git', 'rev-parse', '--short=12', 'HEAD'], root);
  if (!commit.ok) return commit;
  const status = await readCommand(['git', 'status', '--porcelain'], root);
  return status.ok ? ok(versionOf(commit.value, status.value)) : status;
}

/**
 * Builds the release tarball: both binaries, the standalone web server, the host files, the skills and VERSION, checked for anything that must not ship.
 * @param root The repository root.
 * @param target The machine the release runs on.
 * @param bun The bun executable that runs the builder.
 * @returns The tarball's path, or the first problem.
 */
export async function buildRelease(
  root: string,
  target: Target,
  bun: string,
): Promise<Result<string, Problem>> {
  const version = await readVersion(root);
  if (!version.ok) return version;
  const output = join(root, 'dist/release');
  const stage = join(output, `edgar-${version.value}-${target}`);
  const tarball = join(output, tarballName(version.value, target));
  const cleared = await io(`clear ${stage}`, async () => {
    await rm(stage, { recursive: true, force: true });
    await mkdir(join(stage, 'bin'), { recursive: true });
  });
  if (!cleared.ok) return cleared;
  for (const step of buildSteps(root, stage, target, bun)) {
    const ran = await runStep(step);
    if (!ran.ok) return ran;
  }
  const copied = await copyFiles(root, stage);
  if (!copied.ok) return copied;
  const written = await io('write VERSION', () =>
    Bun.write(join(stage, 'VERSION'), `${version.value}\n`),
  );
  if (!written.ok) return written;
  const entries = await entriesOf(stage);
  if (!entries.ok) return entries;
  const forbidden = forbiddenEntries(entries.value);
  if (forbidden.length > 0) {
    return err(problem(errors, 'error_release_forbidden', { entries: forbidden.join(', ') }));
  }
  const packed = await runStep({
    argv: ['tar', '--owner=0', '--group=0', '--numeric-owner', '-czf', tarball, '-C', stage, '.'],
    cwd: root,
  });
  if (!packed.ok) return packed;
  const removed = await io(`remove ${stage}`, () => rm(stage, { recursive: true, force: true }));
  return removed.ok ? ok(tarball) : removed;
}
