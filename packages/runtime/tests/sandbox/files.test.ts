import { afterAll, describe, expect, mock, test } from 'bun:test';
import * as promises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { link, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } = promises;
const proc = { broken: false };
await mock.module('node:fs/promises', () => ({
  ...promises,
  readlink: (path: string) =>
    proc.broken ? Promise.reject(new Error('no /proc here')) : readlink(path),
}));
const { readWithin, writeWithin } = await import('../../src/sandbox/files');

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
await link(join(outside, 'secret.env'), join(slot, 'hard.env'));
const beside = join(root, 'beside');
await mkdir(beside);
await writeFile(join(beside, 'plain.env'), 'TOKEN=2\n');
await mkdir(join(root, 'links'));
await symlink(slot, join(root, 'links', 'beside'));
const linkedRoot = join(root, 'links', 'beside');

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('readWithin', () => {
  test('places a path by its checked words, so a root that is a link cannot be climbed out of', async () => {
    expect(await readWithin(linkedRoot, '../beside/plain.env')).toEqual({ ok: true, value: null });
  });

  test('reads a regular file whole', async () => {
    expect(await readWithin(slot, 'src/kept.ts')).toEqual({
      ok: true,
      value: { bytes: new TextEncoder().encode('export {};\n'), truncated: false },
    });
  });

  test('reads at most the limit and says the file goes on', async () => {
    expect([
      await readWithin(slot, 'src/kept.ts', 6),
      await readWithin(slot, 'src/kept.ts', 11),
    ]).toEqual([
      { ok: true, value: { bytes: new TextEncoder().encode('export'), truncated: true } },
      { ok: true, value: { bytes: new TextEncoder().encode('export {};\n'), truncated: false } },
    ]);
  });

  test.skipIf(process.platform !== 'linux')(
    'keeps to the limit for a file that holds more than its size said',
    async () => {
      const read = await readWithin('/proc/self', 'status', 10);
      expect(read).toMatchObject({ ok: true, value: { truncated: true } });
      expect(read.ok && read.value !== null ? read.value.bytes.length : -1).toBeLessThanOrEqual(10);
    },
  );

  test.skipIf(process.platform !== 'linux')(
    'refuses a file when the kernel cannot name the open file',
    async () => {
      proc.broken = true;
      const read = await readWithin(slot, 'src/kept.ts');
      proc.broken = false;
      expect(read).toMatchObject({ ok: false, error: { code: 'error_path_outside' } });
    },
  );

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
    ['a hard link to a file outside', 'hard.env'],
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
  test('writes under the real root, never beside a root that is a link', async () => {
    const written = await writeWithin(
      linkedRoot,
      '../beside/dropped.txt',
      new TextEncoder().encode('x'),
    );
    expect(written).toEqual({ ok: true, value: undefined });
    expect(await readdir(beside)).toEqual(['plain.env']);
    expect(await readFile(join(slot, 'dropped.txt'), 'utf8')).toBe('x');
  });

  test('writes a file and the folders on its way', async () => {
    expect(
      await writeWithin(slot, 'tests/deep/new.test.ts', new TextEncoder().encode('x')),
    ).toEqual({ ok: true, value: undefined });
    expect(await readFile(join(slot, 'tests', 'deep', 'new.test.ts'), 'utf8')).toBe('x');
  });

  test.each([
    ['a linked folder that leads out', 'away/planted.ts'],
    ['a link to a file outside', 'linked.env'],
    ['a hard link to a file outside', 'hard.env'],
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
