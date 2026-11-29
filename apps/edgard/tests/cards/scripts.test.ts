import { afterAll, describe, expect, test } from 'bun:test';
import { scriptsFolder } from '@edgar/runtime';
import { existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeScripts } from '../../src/cards/scripts';

const root = await mkdtemp(join(tmpdir(), 'edgar-scripts-'));
const slots: string[] = [];

afterAll(async () => {
  for (const slot of slots)
    if (existsSync(scriptsFolder(slot))) await chmod(scriptsFolder(slot), 0o755);
  await rm(root, { recursive: true, force: true });
});

/**
 * Makes a workspace scripts folder and an empty slot with its git folder.
 * @param name A name for both.
 * @returns The scripts folder and the slot.
 */
async function folders(name: string): Promise<{ readonly source: string; readonly slot: string }> {
  const source = join(root, name, 'workspace', 'bin');
  const slot = join(root, name, 'slot');
  await mkdir(source, { recursive: true });
  await mkdir(join(slot, '.git'), { recursive: true });
  slots.push(slot);
  return { source, slot };
}

describe('placeScripts', () => {
  test('copies each top-level script into the slot, read-only, in a read-only folder', async () => {
    const { source, slot } = await folders('copies');
    await writeFile(join(source, 'qa-tests'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
    expect(await placeScripts(source, slot)).toEqual({ ok: true, value: undefined });
    const folder = scriptsFolder(slot);
    expect(await readdir(folder)).toEqual(['qa-tests']);
    expect((await stat(join(folder, 'qa-tests'))).mode & 0o777).toBe(0o555);
    expect((await stat(folder)).mode & 0o777).toBe(0o555);
  });

  test('leaves out .env, other dotfiles, links and folders', async () => {
    const { source, slot } = await folders('skips');
    await writeFile(join(root, 'skips', 'workspace', '.env'), 'EXAMPLE_TOKEN=acme\n');
    await writeFile(join(source, '.env'), 'EXAMPLE_TOKEN=acme\n');
    await writeFile(join(source, '.hidden'), 'acme\n');
    await symlink(join(root, 'skips', 'workspace', '.env'), join(source, 'linked'));
    await mkdir(join(source, 'nested'));
    await writeFile(join(source, 'lint-check'), '#!/bin/sh\n');
    expect(await placeScripts(source, slot)).toMatchObject({ ok: true });
    expect(await readdir(scriptsFolder(slot))).toEqual(['lint-check']);
  });

  test('refreshes the copy, so a script removed from the workspace or planted in the slot is gone', async () => {
    const { source, slot } = await folders('refresh');
    await writeFile(join(source, 'old-check'), '#!/bin/sh\n');
    await placeScripts(source, slot);
    await rm(join(source, 'old-check'));
    await writeFile(join(source, 'new-check'), '#!/bin/sh\n');
    expect(await placeScripts(source, slot)).toMatchObject({ ok: true });
    expect(await readdir(scriptsFolder(slot))).toEqual(['new-check']);
  });

  test('refuses a folder whose scripts pass the size cap', async () => {
    const { source, slot } = await folders('large');
    await writeFile(join(source, 'huge-tool'), '');
    await truncate(join(source, 'huge-tool'), 16 * 1024 ** 2 + 1);
    expect(await placeScripts(source, slot)).toMatchObject({
      ok: false,
      error: { code: 'error_check_scripts_too_large' },
    });
    expect(existsSync(scriptsFolder(slot))).toBe(false);
  });

  test('refuses a scripts folder that is missing or is a link', async () => {
    const { source, slot } = await folders('missing');
    const linked = join(root, 'missing', 'workspace', 'tools');
    await symlink(source, linked);
    expect(await placeScripts(join(source, 'absent'), slot)).toMatchObject({
      ok: false,
      error: { code: 'error_check_scripts_unreadable' },
    });
    expect(await placeScripts(linked, slot)).toMatchObject({
      ok: false,
      error: { code: 'error_check_scripts_unreadable' },
    });
  });
});
