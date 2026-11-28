import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeWorkspace } from '../../src/workspace/write';

const files = [{ path: 'edgar.toml', content: '[workspace]\nname = "demo"\n' }];
const folders: string[] = [];

afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

describe('writeWorkspace', () => {
  test('refuses to write over a workspace unless forced', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-write-'));
    folders.push(root);
    expect(await writeWorkspace(root, files, { force: false })).toEqual({
      ok: true,
      value: ['edgar.toml'],
    });
    expect(await writeWorkspace(root, files, { force: false })).toMatchObject({
      ok: false,
      error: [{ code: 'error_workspace_exists' }],
    });
    expect(await writeWorkspace(root, files, { force: true })).toEqual({
      ok: true,
      value: ['edgar.toml'],
    });
  });

  test('refuses to write over any existing file unless forced, and writes nothing then', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-write-'));
    folders.push(root);
    await Bun.write(join(root, 'README.md'), 'mine');
    const both = [...files, { path: 'README.md', content: 'generated' }];
    expect(await writeWorkspace(root, both, { force: false })).toMatchObject({
      ok: false,
      error: [{ code: 'error_workspace_exists' }],
    });
    expect(await Bun.file(join(root, 'edgar.toml')).exists()).toBe(false);
    expect(await readFile(join(root, 'README.md'), 'utf8')).toBe('mine');
  });

  test('refuses to write through a symbolic link, even when forced', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-write-'));
    const outside = await mkdtemp(join(tmpdir(), 'edgar-outside-'));
    folders.push(root, outside);
    await symlink(outside, join(root, 'agents'));
    await mkdir(join(root, 'skills'));
    await symlink(join(outside, 'target.md'), join(root, 'skills', 'SKILL.md'));
    const linked = [
      { path: 'agents/orchestrator/AGENT.md', content: 'x' },
      { path: 'skills/SKILL.md', content: 'x' },
    ];
    expect(await writeWorkspace(root, linked, { force: true })).toMatchObject({
      ok: false,
      error: [{ code: 'error_workspace_link' }, { code: 'error_workspace_link' }],
    });
    expect(await Bun.file(join(outside, 'orchestrator', 'AGENT.md')).exists()).toBe(false);
    expect(await Bun.file(join(outside, 'target.md')).exists()).toBe(false);
  });

  test('writes a private file with mode 0600, and keeps an existing one with or without force', async () => {
    const root = await mkdtemp(join(tmpdir(), 'edgar-write-'));
    folders.push(root);
    const secret = [{ path: '.env', content: 'generated', private: true as const }];
    expect(await writeWorkspace(root, secret, { force: false })).toEqual({
      ok: true,
      value: ['.env'],
    });
    const mode = (await stat(join(root, '.env'))).mode & 0o777;
    await Bun.write(join(root, '.env'), 'filled in');
    expect([
      await writeWorkspace(root, secret, { force: true }),
      await writeWorkspace(root, secret, { force: false }),
    ]).toEqual([
      { ok: true, value: [] },
      { ok: true, value: [] },
    ]);
    expect({ mode, kept: await readFile(join(root, '.env'), 'utf8') }).toEqual({
      mode: 0o600,
      kept: 'filled in',
    });
  });

  test('returns a value when a file cannot be written', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'edgar-write-'));
    folders.push(parent);
    const blocker = join(parent, 'file');
    await Bun.write(blocker, 'not a folder');
    expect(await writeWorkspace(join(blocker, 'inside'), files, { force: false })).toMatchObject({
      ok: false,
      error: [{ code: 'error_workspace_unwritable' }],
    });
  });
});
