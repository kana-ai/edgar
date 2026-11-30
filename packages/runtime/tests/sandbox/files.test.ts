import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readWithin, writeWithin } from '../../src/sandbox/files';

const root = await mkdtemp(join(tmpdir(), 'edgar-files-'));
const slot = join(root, 'slot');
const outside = join(root, 'outside');
await mkdir(join(slot, 'src'), { recursive: true });
await mkdir(outside, { recursive: true });
await writeFile(join(slot, 'src', 'kept.ts'), 'export {};\n');
await writeFile(join(outside, 'secret.env'), 'TOKEN=1\n');
await symlink(join(outside, 'secret.env'), join(slot, 'linked.env'));
await symlink(join(slot, 'src', 'kept.ts'), join(slot, 'alias.ts'));
await symlink(outside, join(slot, 'away'));
await symlink(join(slot, 'src'), join(slot, 'source'));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('readWithin', () => {
  test('reads a regular file with its size', async () => {
    expect(await readWithin(slot, 'src/kept.ts')).toEqual({
      ok: true,
      value: { bytes: new TextEncoder().encode('export {};\n'), size: 11 },
    });
  });

  test('reads at most the limit and still gives the whole size', async () => {
    expect(await readWithin(slot, 'src/kept.ts', 6)).toEqual({
      ok: true,
      value: { bytes: new TextEncoder().encode('export'), size: 11 },
    });
  });

  test('answers null for a file that does not exist', async () => {
    expect([
      await readWithin(slot, 'src/deleted.ts'),
      await readWithin(slot, 'src/kept.ts/below'),
    ]).toEqual([
      { ok: true, value: null },
      { ok: true, value: null },
    ]);
  });

  test.each([
    ['a link to a file outside', 'linked.env'],
    ['a link to a file inside, which a commit would turn into a copy', 'alias.ts'],
    ['a file under a linked folder that leads out', 'away/secret.env'],
    ['a file under a linked folder that stays inside', 'source/kept.ts'],
    ['a parent escape', '../outside/secret.env'],
    ['an absolute path', join(outside, 'secret.env')],
    ['the .git folder', '.git/config'],
    ['a folder', 'src'],
  ])('refuses %s', async (_case, path) => {
    expect(await readWithin(slot, path)).toMatchObject({
      ok: false,
      error: { code: 'error_path_outside' },
    });
  });

  test('says why a folder that cannot be resolved is unreadable', async () => {
    expect(await readWithin(join(root, 'none'), 'src/kept.ts')).toMatchObject({
      ok: false,
      error: { code: 'error_path_unreadable' },
    });
  });
});

describe('writeWithin', () => {
  test('writes a file and the folders on its way', async () => {
    expect(
      await writeWithin(slot, 'tests/deep/new.test.ts', new TextEncoder().encode('x')),
    ).toEqual({ ok: true, value: undefined });
    expect(await readFile(join(slot, 'tests', 'deep', 'new.test.ts'), 'utf8')).toBe('x');
  });

  test.each([
    ['a linked folder that leads out', 'away/planted.ts'],
    ['a link to a file outside', 'linked.env'],
    ['a parent escape', '../outside/planted.ts'],
  ])('refuses %s and writes nothing outside', async (_case, path) => {
    expect(await writeWithin(slot, path, new TextEncoder().encode('x'))).toMatchObject({
      ok: false,
      error: { code: 'error_path_outside' },
    });
    expect((await readdir(outside)).sort()).toEqual(['secret.env']);
    expect(await readFile(join(outside, 'secret.env'), 'utf8')).toBe('TOKEN=1\n');
  });
});
