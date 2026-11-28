import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDefinitions } from '../../src/skills/loader';

const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

/**
 * Makes a temporary workspace holding the given files.
 * @param files The files' text by path under the root.
 * @returns The workspace root.
 */
async function workspace(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'edgar-agents-'));
  folders.push(root);
  for (const [path, text] of Object.entries(files)) await Bun.write(join(root, path), text);
  return root;
}

describe('readDefinitions', () => {
  test('reads every definition folder in name order, and nothing when the folder is missing', async () => {
    const root = await workspace({ 'skills/b/SKILL.md': 'b', 'skills/a/SKILL.md': 'a' });
    expect(await readDefinitions(root, 'skills', 'SKILL.md')).toMatchObject({
      ok: true,
      value: [
        { folder: 'a', file: 'skills/a/SKILL.md', text: 'a' },
        { folder: 'b', file: 'skills/b/SKILL.md', text: 'b' },
      ],
    });
    expect(await readDefinitions(root, 'agents', 'AGENT.md')).toEqual({ ok: true, value: [] });
  });

  test('refuses a linked folder and a linked file', async () => {
    const outside = await workspace({ 'secret/SKILL.md': 'outside' });
    const root = await workspace({ 'skills/own/README.md': 'x' });
    await symlink(join(outside, 'secret'), join(root, 'skills', 'linked'));
    await symlink(join(outside, 'secret', 'SKILL.md'), join(root, 'skills', 'own', 'SKILL.md'));
    expect(await readDefinitions(root, 'skills', 'SKILL.md')).toMatchObject({
      ok: false,
      error: [{ code: 'error_definition_symlink' }],
    });
    await rm(join(root, 'skills', 'linked'));
    expect(await readDefinitions(root, 'skills', 'SKILL.md')).toMatchObject({
      ok: false,
      error: [{ code: 'error_definition_symlink' }],
    });
  });

  test('names a definition folder that lacks its file', async () => {
    const root = await workspace({});
    await mkdir(join(root, 'agents', 'empty'), { recursive: true });
    expect(await readDefinitions(root, 'agents', 'AGENT.md')).toMatchObject({
      ok: false,
      error: [{ code: 'error_definition_missing' }],
    });
  });
});
