import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** The fields of a package's `package.json` that a packed copy keeps, as the repository writes them. */
export const Manifest = z.object({
  name: z.string().regex(/^@edgar\/[a-z0-9-]+$/),
  license: z.string().min(1),
  type: z.literal('module'),
  exports: z.record(z.string(), z.string()),
  dependencies: z.record(z.string(), z.string()).default({}),
});
/** A package's `package.json`, as the repository writes it. */
export type Manifest = z.infer<typeof Manifest>;

/** The `package.json` a packed copy ships with. */
export interface PackedManifest {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly repository: { readonly type: 'git'; readonly url: string };
  readonly type: 'module';
  readonly exports: Readonly<Record<string, string>>;
  readonly files: readonly string[];
  readonly dependencies: Readonly<Record<string, string>>;
}

/** What a release is: its version, the GitHub repository that builds it, and the npm scope of that repository's owner. */
export interface Release {
  readonly version: string;
  readonly repository: string;
  readonly scope: string;
}

/**
 * Reads the release from the tag that starts it and the repository it runs in.
 * @param tag The tag, such as `v1.2.3`.
 * @param repository The repository, as owner/name, where the owner is a GitHub login: letters, digits and hyphens.
 * @returns The release, or `error_release_tag_invalid`.
 */
export function releaseOf(
  tag: string | undefined,
  repository: string | undefined,
): Result<Release, Problem> {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag ?? '')?.[1];
  const owner = /^([A-Za-z0-9-]+)\/[\w.-]+$/.exec(repository ?? '')?.[1];
  if (version === undefined || repository === undefined || owner === undefined)
    return err(
      problem(errors, 'error_release_tag_invalid', {
        tag: tag ?? 'none',
        repository: repository ?? 'none',
      }),
    );
  return ok({ version, repository, scope: `@${owner.toLowerCase()}` });
}

/**
 * Names a package's tarball.
 * @param name The package name, such as `@edgar/core`.
 * @param version The release version.
 * @returns The file name, such as `edgar-core-1.2.3.tgz`.
 */
export function packageTarballName(name: string, version: string): string {
  return `${stemOf(name)}-${version}.tgz`;
}

/**
 * Names a package on npm, under the scope of the GitHub owner that releases it; a workspace installs it under its own name with an npm alias, so its imports stay `@edgar/*`.
 * @param name The package name, such as `@edgar/core`.
 * @param release The release, whose scope `releaseOf` derived from its repository.
 * @returns The npm name, such as `@kana-ai/edgar-core`.
 */
export function registryName(name: string, release: Release): string {
  return `${release.scope}/${stemOf(name)}`;
}

/**
 * Drops the scope sign of a package name and joins its two parts.
 * @param name The package name, such as `@edgar/core`.
 * @returns The stem, such as `edgar-core`.
 */
function stemOf(name: string): string {
  return name.replace(/^@/, '').replace('/', '-');
}

/**
 * Picks the packages a release packs: of the ones a running EDGAR resolves a workspace's imports to, every one whose `@edgar/*` dependencies are all packed, so each tarball installs from the same release alone.
 * @param manifests The manifests of core and the extensions.
 * @param builtIn The packages EDGAR resolves a workspace's `@edgar/*` imports to.
 * @returns The names of the packed packages.
 */
export function packedNames(
  manifests: readonly Manifest[],
  builtIn: ReadonlySet<string>,
): ReadonlySet<string> {
  const packed = new Set<string>();
  let grew = true;
  while (grew) {
    const before = packed.size;
    for (const manifest of manifests.filter((entry) => builtIn.has(entry.name))) {
      const inner = Object.keys(manifest.dependencies).filter((name) => name.startsWith('@edgar/'));
      if (inner.every((name) => packed.has(name))) packed.add(manifest.name);
    }
    grew = packed.size > before;
  }
  return packed;
}

/**
 * Writes the manifest a packed copy ships with: its npm name, the release version, the releasing repository, catalog versions pinned, and each workspace dependency as an npm alias of the same release; scripts, development dependencies and the private mark are left out.
 * @param manifest The package's manifest.
 * @param release The release.
 * @param catalog The root catalog of dependency versions.
 * @param packed The packages the release packs.
 * @returns The packed manifest, or `error_release_manifest_invalid` for a dependency it cannot pin.
 */
export function packedManifest(
  manifest: Manifest,
  release: Release,
  catalog: Readonly<Record<string, string>>,
  packed: ReadonlySet<string>,
): Result<PackedManifest, Problem> {
  const dependencies: Record<string, string> = {};
  for (const [name, wanted] of Object.entries(manifest.dependencies)) {
    const pinned =
      wanted === 'catalog:'
        ? Object.hasOwn(catalog, name)
          ? catalog[name]
          : undefined
        : wanted.startsWith('workspace:') && packed.has(name)
          ? `npm:${registryName(name, release)}@${release.version}`
          : undefined;
    if (pinned === undefined)
      return err(
        problem(errors, 'error_release_manifest_invalid', {
          package: manifest.name,
          reason: `its dependency ${name} is neither in the root catalog nor a package the release packs; a packed package names each dependency as catalog: or workspace:`,
        }),
      );
    dependencies[name] = pinned;
  }
  const { license, type, exports } = manifest;
  const name = registryName(manifest.name, release);
  const repository: PackedManifest['repository'] = {
    type: 'git',
    url: `git+https://github.com/${release.repository}.git`,
  };
  const files = ['src', 'README.md', 'LICENSE'];
  return ok({
    name,
    version: release.version,
    license,
    repository,
    type,
    exports,
    files,
    dependencies,
  });
}
