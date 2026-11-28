import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@edgar/core';
import { hostResolver, hostShim, loadConfiguration } from '../../src/extensions/load';

const resolveHost = hostResolver({ '@edgar/core': core });
const folders: string[] = [];

/**
 * Makes a temporary workspace holding one edgar.config.ts.
 * @param configuration The file's text.
 * @returns The workspace root.
 */
async function workspaceWith(configuration: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-config-test-'));
  folders.push(root);
  await Bun.write(join(root, 'edgar.config.ts'), configuration);
  return root;
}

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('loadConfiguration', () => {
  test('a workspace without edgar.config.ts has no extensions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-config-test-'));
    folders.push(root);
    expect(await loadConfiguration(root, {}, resolveHost)).toEqual({
      ok: true,
      value: { found: false, extensions: [], mounts: [] },
    });
  });

  test('loads a config that imports Edgar packages and a local file', async () => {
    const root = await workspaceWith(
      "import { defineConfig } from '@edgar/core';\nimport { list } from './list';\nexport default defineConfig({ extensions: list });\n",
    );
    await Bun.write(join(root, 'list.ts'), 'export const list = [];\n');
    expect(await loadConfiguration(root, {}, resolveHost)).toEqual({
      ok: true,
      value: { found: true, extensions: [], mounts: [] },
    });
  });

  test('hands the config the host module itself, with no node_modules beside the workspace', async () => {
    const marker = { name: 'marker' };
    const root = await workspaceWith(
      "import { defineConfig } from '@edgar/core';\nimport { marker } from '@edgar/host-test';\nexport default defineConfig({ extensions: [] });\nexport { marker };\n",
    );
    const resolver = hostResolver({ '@edgar/core': core, '@edgar/host-test': { marker } });
    const result = await loadConfiguration(root, {}, resolver);
    expect(result.ok).toBe(true);
    expect(await Bun.file(join(root, 'node_modules')).exists()).toBe(false);
    const written = await Array.fromAsync(
      new Bun.Glob('*.js').scan(join(root, '.edgar', 'configuration')),
    );
    const imported: unknown = await import(join(root, '.edgar', 'configuration', written[0] ?? ''));
    expect(Reflect.get(Object(imported), 'marker')).toBe(marker);
  });

  test('writes a shim with every named export and the default one', () => {
    expect(hostShim('@edgar/x', { one: 1, default: 2, 'not-a-name': 3 })).toBe(
      [
        'const host = globalThis[Symbol.for("edgar.configuration.host")].get("@edgar/x");',
        'export const one = host.one;',
        'export default host.default;',
      ].join('\n'),
    );
  });

  test('answers undefined for a module the host does not ship', () => {
    expect(resolveHost('@edgar/other')).toBeUndefined();
    expect(resolveHost('toString')).toBeUndefined();
  });

  test('refuses a plain object export', async () => {
    const root = await workspaceWith('export default { extensions: [] };\n');
    const result = await loadConfiguration(root, {}, resolveHost);
    expect(result.ok ? 'ok' : result.error[0]?.code).toBe('error_configuration_undefined');
  });

  test('reports a config that does not build', async () => {
    const root = await workspaceWith(
      "import { nothing } from '@edgar/does-not-exist';\nexport default nothing;\n",
    );
    const result = await loadConfiguration(root, {}, resolveHost);
    expect(result.ok ? 'ok' : result.error[0]?.code).toBe('error_configuration_unbuildable');
  });

  test('reports a config that throws while loading', async () => {
    const root = await workspaceWith("throw new Error('boom');\n");
    const result = await loadConfiguration(root, {}, resolveHost);
    expect(result.ok ? 'ok' : result.error[0]?.code).toBe('error_configuration_failed');
  });
});
