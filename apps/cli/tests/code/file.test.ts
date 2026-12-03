import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfined, sizeLimit } from '../../src/code/file';

let base = '';
let root = '';

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'edgar-cli-code-'));
  root = join(base, 'checkout');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(base, 'secret.txt'), 'outside\n');
  await symlink(join(base, 'secret.txt'), join(root, 'leak.txt'));
  await symlink(join(root, 'src', 'a.ts'), join(root, 'alias.ts'));
  await writeFile(join(root, 'big.txt'), '');
  await truncate(join(root, 'big.txt'), sizeLimit + 1);
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('readConfined', () => {
  test('reads a file relative to the root, not to the current folder, and names it relative to the root', async () => {
    expect(process.cwd()).not.toBe(root);
    const read = await readConfined(root, 'src/a.ts');
    expect(read).toEqual({ ok: true, value: { path: 'src/a.ts', text: 'export const a = 1;\n' } });
  });

  test('reads an absolute path inside the root, and a symlink that stays inside it', async () => {
    expect((await readConfined(root, join(root, 'src', 'a.ts'))).ok).toBe(true);
    const alias = await readConfined(root, 'alias.ts');
    expect(alias.ok && alias.value.path).toBe(join('src', 'a.ts'));
  });

  test('refuses a parent path, an absolute path outside and a symlink leading out, though the file exists', async () => {
    for (const file of ['../secret.txt', join(base, 'secret.txt'), 'leak.txt'])
      expect((await readConfined(root, file)).ok).toBe(false);
    expect((await readConfined(base, 'secret.txt')).ok).toBe(true);
  });

  test('refuses a missing file, a folder and a file over the size limit', async () => {
    for (const file of ['nope.ts', 'src', '.', 'big.txt'])
      expect((await readConfined(root, file)).ok).toBe(false);
  });

  test('refuses a root that does not exist', async () => {
    expect((await readConfined(join(base, 'missing'), 'a.ts')).ok).toBe(false);
  });
});
