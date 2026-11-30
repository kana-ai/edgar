import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { errors } from '../error';
import { forbiddenEntries } from '../plan/check';
import {
  Manifest,
  packageTarballName,
  packedManifest,
  packedNames,
  type PackedManifest,
  type Release,
} from '../plan/manifest';
import { entriesOf, io } from './assemble';
import { runStep } from './process';

const RootManifest = z.object({
  workspaces: z.object({ catalog: z.record(z.string(), z.string()) }),
});

interface Found {
  readonly folder: string;
  readonly manifest: Manifest;
}

/**
 * Reads the manifests of core and of every extension.
 * @param root The repository root.
 * @returns Each package's folder and manifest, or the first problem.
 */
async function manifestsOf(root: string): Promise<Result<readonly Found[], Problem>> {
  const listed = await io('list extensions', () => readdir(join(root, 'extensions')));
  if (!listed.ok) return listed;
  const folders = ['packages/core', ...listed.value.toSorted().map((name) => `extensions/${name}`)];
  const found: Found[] = [];
  for (const folder of folders) {
    const read = await io(`read ${folder}/package.json`, () =>
      Bun.file(join(root, folder, 'package.json')).json(),
    );
    if (!read.ok) return read;
    const parsed = Manifest.safeParse(read.value);
    if (!parsed.success)
      return err(
        problem(errors, 'error_release_manifest_invalid', {
          package: folder,
          reason: 'its package.json lacks an @edgar name, a license or exports',
        }),
      );
    found.push({ folder, manifest: parsed.data });
  }
  return ok(found);
}

/**
 * Packs one package in npm's layout: its sources, README, the license and the packed manifest under `package/`, checked for anything that must not ship.
 * @param root The repository root.
 * @param output The folder the tarballs are written to.
 * @param folder The package's folder.
 * @param source The package's name in the repository, which names the tarball.
 * @param manifest The packed manifest.
 * @returns The tarball's path, or the first problem.
 */
async function packOne(
  root: string,
  output: string,
  folder: string,
  source: string,
  manifest: PackedManifest,
): Promise<Result<string, Problem>> {
  const tarball = join(output, packageTarballName(source, manifest.version));
  const stage = tarball.replace(/\.tgz$/, '');
  const into = join(stage, 'package');
  const staged = await io(`stage ${folder}`, async () => {
    await rm(stage, { recursive: true, force: true });
    await mkdir(into, { recursive: true });
    await cp(join(root, folder, 'src'), join(into, 'src'), { recursive: true });
    const readme = Bun.file(join(root, folder, 'README.md'));
    if (await readme.exists()) await Bun.write(join(into, 'README.md'), readme);
    await Bun.write(join(into, 'LICENSE'), Bun.file(join(root, 'LICENSE')));
    await Bun.write(join(into, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  });
  if (!staged.ok) return staged;
  const entries = await entriesOf(stage);
  if (!entries.ok) return entries;
  const forbidden = forbiddenEntries(entries.value, 'sources');
  if (forbidden.length > 0)
    return err(problem(errors, 'error_release_forbidden', { entries: forbidden.join(', ') }));
  const argv = ['tar', '--owner=0', '--group=0', '--numeric-owner', '-czf', tarball];
  const packed = await runStep({ argv: [...argv, '-C', stage, 'package'], cwd: root });
  if (!packed.ok) return packed;
  const removed = await io(`remove ${stage}`, () => rm(stage, { recursive: true, force: true }));
  return removed.ok ? ok(tarball) : removed;
}

/**
 * Packs core and every extension that installs from the release alone, as the tarballs the release attaches and publishes to npm.
 * @param root The repository root.
 * @param release The release the tarballs belong to.
 * @returns The tarballs' paths, or the first problem.
 */
export async function buildPackages(
  root: string,
  release: Release,
): Promise<Result<readonly string[], Problem>> {
  const rootRead = await io('read package.json', () => Bun.file(join(root, 'package.json')).json());
  if (!rootRead.ok) return rootRead;
  const catalog = RootManifest.safeParse(rootRead.value);
  if (!catalog.success)
    return err(
      problem(errors, 'error_release_manifest_invalid', {
        package: 'the root',
        reason: 'its package.json has no workspaces catalog',
      }),
    );
  const found = await manifestsOf(root);
  if (!found.ok) return found;
  const registry = await io('read packages/extensions/package.json', () =>
    Bun.file(join(root, 'packages/extensions/package.json')).json(),
  );
  if (!registry.ok) return registry;
  const builtIn = new Set(Object.keys(Manifest.parse(registry.value).dependencies));
  const packed = packedNames(
    found.value.map((entry) => entry.manifest),
    builtIn,
  );
  const output = join(root, 'dist/packages');
  const tarballs: string[] = [];
  for (const { folder, manifest } of found.value.filter((entry) =>
    packed.has(entry.manifest.name),
  )) {
    const written = packedManifest(manifest, release, catalog.data.workspaces.catalog, packed);
    if (!written.ok) return written;
    const tarball = await packOne(root, output, folder, manifest.name, written.value);
    if (!tarball.ok) return tarball;
    tarballs.push(tarball.value);
  }
  return ok(tarballs);
}
