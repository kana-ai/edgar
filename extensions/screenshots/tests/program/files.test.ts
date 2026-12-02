import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildersOf, listed } from '../../src/program/files.ts';

let top = '';

beforeAll(async () => {
  top = await mkdtemp(join(tmpdir(), 'screenshots-files-'));
  for (const folder of ['web', '.git', 'web/node_modules/x', '.hidden', 'app', 'bad', 'plain'])
    await mkdir(join(top, folder), { recursive: true });
  await writeFile(join(top, 'web/index.html'), 'x');
  await writeFile(join(top, 'web/node_modules/x/index.html'), 'x');
  await writeFile(join(top, '.git/index.html'), 'x');
  await writeFile(join(top, '.hidden/index.html'), 'x');
  await writeFile(join(top, 'app/package.json'), JSON.stringify({ scripts: { build: 'x' } }));
  await writeFile(join(top, 'bad/package.json'), '{');
  await writeFile(join(top, 'plain/package.json'), JSON.stringify({ scripts: { lint: 'x' } }));
  await symlink('/etc', join(top, 'web/link'));
});
afterAll(() => rm(top, { recursive: true, force: true }));

describe('listed', () => {
  test('lists the files, without hidden folders, installed packages or anything behind a link', async () => {
    expect(await listed(top, 100)).toEqual([
      'app/package.json',
      'bad/package.json',
      'plain/package.json',
      'web/index.html',
    ]);
  });

  test('stops at the limit', async () => {
    expect(await listed(top, 2)).toHaveLength(2);
  });

  test('lists nothing in a folder it cannot read', async () => {
    expect(await listed(join(top, 'nowhere'), 10)).toEqual([]);
  });
});

describe('buildersOf', () => {
  test('names the folders whose package builds or serves its pages', async () => {
    expect(await buildersOf(top, await listed(top, 100))).toEqual(['app']);
  });
});
