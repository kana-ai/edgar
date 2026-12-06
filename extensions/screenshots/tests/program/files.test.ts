import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildersOf,
  listed,
  packagesOf,
  sourcesOf,
  tellersOf,
  usersOf,
} from '../../src/program/files.ts';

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
  await mkdir(join(top, 'book/.storybook'), { recursive: true });
  const book = {
    name: '@m/book',
    scripts: { 'build-storybook': 'x' },
    peerDependencies: { vue: '3' },
  };
  await writeFile(join(top, 'book/package.json'), JSON.stringify(book));
  await writeFile(join(top, 'book/.storybook/preview.ts'), 'y');
  await writeFile(join(top, 'book/a.tsx'), 'z');
  await writeFile(join(top, 'book/large.ts'), 'z'.repeat(600_000));
  await symlink('/etc', join(top, 'web/link'));
});
afterAll(() => rm(top, { recursive: true, force: true }));

describe('listed', () => {
  test('lists the files, without hidden folders, installed packages or anything behind a link', async () => {
    expect(await listed(top, 100)).toEqual([
      'app/package.json',
      'bad/package.json',
      'book/a.tsx',
      'book/large.ts',
      'book/package.json',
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
    const packages = await packagesOf(top, await listed(top, 100));
    expect(buildersOf(packages)).toEqual(['app', 'book']);
    expect(tellersOf(packages)).toEqual(['book']);
    expect(packages.find(({ folder }) => folder === 'book')).toEqual({
      folder: 'book',
      name: '@m/book',
      scripts: ['build-storybook'],
      needs: ['vue'],
    });
  });
});

describe('usersOf', () => {
  test('names, for each named package, the built folders that need it', () => {
    const packages = [
      { folder: 'apps/web', name: 'web', scripts: ['build'], needs: ['@x/format', 'react'] },
      { folder: 'apps/api', name: 'api', scripts: ['build'], needs: ['@x/format'] },
      { folder: 'packages/format', name: '@x/format', scripts: [], needs: [] },
      { folder: 'packages/alone', name: '@x/alone', scripts: [], needs: [] },
      { folder: 'tools', name: undefined, scripts: [], needs: [] },
    ];
    expect([...usersOf(packages, ['apps/web', 'apps/api'])]).toEqual([
      ['packages/format', ['apps/web', 'apps/api']],
    ]);
  });
});

describe('sourcesOf', () => {
  test('reads what imports and is imported, and how stories are drawn, but no file too large to be written by hand', async () => {
    const files = await listed(top, 100);
    expect(await sourcesOf(top, files, ['book'])).toEqual(
      new Map([
        ['book/a.tsx', 'z'],
        ['book/.storybook/preview.ts', 'y'],
      ]),
    );
  });
});
