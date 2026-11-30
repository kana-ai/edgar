import { describe, expect, test } from 'bun:test';
import {
  Manifest,
  packageTarballName,
  packedManifest,
  packedNames,
  registryName,
  releaseOf,
} from '../../src/plan/manifest';

const release = { version: '1.2.3', repository: 'acme/edgar', scope: '@acme' };

const catalog = { zod: '4.1.0' };

/**
 * Parses a manifest as the repository writes one.
 * @param name The package name.
 * @param dependencies Its dependencies.
 * @returns The parsed manifest.
 */
function manifestOf(name: string, dependencies: Record<string, string>): Manifest {
  return Manifest.parse({
    name,
    private: true,
    license: 'Apache-2.0',
    type: 'module',
    exports: { '.': './src/index.ts' },
    scripts: { test: 'bun test' },
    dependencies,
    devDependencies: { '@types/bun': 'catalog:' },
  });
}

const core = manifestOf('@edgar/core', { zod: 'catalog:' });
const linear = manifestOf('@edgar/extension-linear', {
  '@edgar/core': 'workspace:*',
  zod: 'catalog:',
});

describe('releaseOf', () => {
  test('reads the version from a release tag', () => {
    expect(releaseOf('v1.2.3', 'acme/edgar')).toEqual({ ok: true, value: release });
  });

  test('refuses a tag that is not a release version, and a repository that is not owner/name', () => {
    const cases: readonly (readonly [string | undefined, string | undefined])[] = [
      [undefined, 'acme/edgar'],
      ['1.2.3', 'acme/edgar'],
      ['v1.2', 'acme/edgar'],
      ['v1.2.3', undefined],
      ['v1.2.3', 'acme'],
      ['v1.2.3', 'ac_me/edgar'],
      ['v1.2.3', '../edgar'],
    ];
    for (const [tag, repository] of cases) {
      const refused = releaseOf(tag, repository);
      expect(refused.ok ? undefined : refused.error.code).toBe('error_release_tag_invalid');
    }
  });
});

describe('packageTarballName', () => {
  test('names a tarball after the package without its scope sign', () => {
    expect(packageTarballName('@edgar/extension-linear', '1.2.3')).toBe(
      'edgar-extension-linear-1.2.3.tgz',
    );
  });
});

describe('registryName', () => {
  test('names a package on npm under the lower-cased scope of the releasing owner', () => {
    const read = releaseOf('v1.2.3', 'Kana-AI/edgar');
    expect(read.ok && registryName('@edgar/core', read.value)).toBe('@kana-ai/edgar-core');
    expect(registryName('@edgar/extension-linear', release)).toBe('@acme/edgar-extension-linear');
  });
});

describe('packedNames', () => {
  test('packs core and every built-in package whose workspace dependencies are all packed', () => {
    const adapter = manifestOf('@edgar/extension-codex', {
      '@edgar/core': 'workspace:*',
      '@edgar/runtime': 'workspace:*',
    });
    const docker = manifestOf('@edgar/extension-docker', { '@edgar/core': 'workspace:*' });
    const builtIn = new Set(['@edgar/core', '@edgar/extension-linear', '@edgar/extension-codex']);
    expect([...packedNames([core, linear, adapter, docker], builtIn)].sort()).toEqual([
      '@edgar/core',
      '@edgar/extension-linear',
    ]);
  });
});

describe('packedManifest', () => {
  const packed = new Set(['@edgar/core', '@edgar/extension-linear']);

  test('gives the npm name, the tag version and the repository, pins catalog versions, and aliases a workspace dependency to the same release on npm', () => {
    expect(packedManifest(linear, release, catalog, packed)).toEqual({
      ok: true,
      value: {
        name: '@acme/edgar-extension-linear',
        version: '1.2.3',
        license: 'Apache-2.0',
        repository: { type: 'git', url: 'git+https://github.com/acme/edgar.git' },
        type: 'module',
        exports: { '.': './src/index.ts' },
        files: ['src', 'README.md', 'LICENSE'],
        dependencies: {
          '@edgar/core': 'npm:@acme/edgar-core@1.2.3',
          zod: '4.1.0',
        },
      },
    });
  });

  test('refuses a catalog dependency the root catalog does not name', () => {
    const refused = packedManifest(core, release, {}, packed);
    expect(refused.ok ? undefined : refused.error.code).toBe('error_release_manifest_invalid');
  });

  test('refuses a dependency named by anything but catalog: or workspace:, and a name only the prototype holds', () => {
    for (const wanted of ['^1.0.0', 'file:../x', 'link:../x', 'github:acme/x', 'catalog:named']) {
      const refused = packedManifest(
        manifestOf('@edgar/extension-x', { zod: wanted }),
        release,
        catalog,
        packed,
      );
      expect(refused.ok ? undefined : refused.error.code).toBe('error_release_manifest_invalid');
    }
    const inherited = manifestOf('@edgar/extension-x', { constructor: 'catalog:' });
    const refused = packedManifest(inherited, release, catalog, packed);
    expect(refused.ok ? undefined : refused.error.code).toBe('error_release_manifest_invalid');
  });

  test('refuses a workspace dependency the release does not pack', () => {
    const refused = packedManifest(linear, release, catalog, new Set(['@edgar/extension-linear']));
    expect(refused.ok ? undefined : refused.error.code).toBe('error_release_manifest_invalid');
  });
});
