import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { built, type Run } from '../../src/program/build.ts';
import type { Built } from '../../src/program/shapes.ts';

let top = '';

beforeEach(async () => {
  top = await mkdtemp(join(tmpdir(), 'screenshots-build-'));
});
afterEach(() => rm(top, { recursive: true, force: true }));

/**
 * Writes files into the copy.
 * @param files The files, JSON for a value that is no text.
 */
async function write(files: Readonly<Record<string, unknown>>): Promise<void> {
  for (const [file, value] of Object.entries(files)) {
    await mkdir(dirname(join(top, file)), { recursive: true });
    await writeFile(join(top, file), typeof value === 'string' ? value : JSON.stringify(value));
  }
}

/**
 * Builds a folder of the copy.
 * @param folder The folder.
 * @param answer What each command does.
 * @returns What it gave, the commands it ran, and what it said before each.
 */
async function build(folder: string, answer: Run = () => Promise.resolve('done')) {
  const ran: string[] = [];
  const said: Built[] = [];
  const run: Run = async (program, given, where) => {
    ran.push(`${where}: ${[program, ...given].join(' ')}`);
    return answer(program, given, where);
  };
  const given = await built(top, folder, run, (before) => {
    said.push(before);
    return Promise.resolve();
  });
  return { given, ran, said };
}

describe('built', () => {
  test('installs, builds and gives the folder the build made', async () => {
    await write({ 'app/package.json': { scripts: { build: 'x' } }, 'pnpm-lock.yaml': '' });
    const { given, ran, said } = await build('app', async (_, given) => {
      if (given.includes('build')) await write({ 'app/dist/index.html': 'x' });
      return 'done';
    });
    expect(ran).toEqual(['.: pnpm install --frozen-lockfile', 'app: pnpm run build']);
    expect(given).toEqual({
      kind: 'files',
      root: 'app/dist',
      entries: ['index.html'],
      single: true,
    });
    expect(said).toEqual([
      { kind: 'failed', step: 'install', program: 'pnpm' },
      { kind: 'failed', step: 'build', program: 'pnpm' },
    ]);
  });

  test('does not install what the project’s setup already installed', async () => {
    await write({
      'app/package.json': { scripts: { build: 'x' } },
      'yarn.lock': '',
      'node_modules/a/package.json': {},
    });
    expect((await build('app')).ran).toEqual(['app: yarn run build']);
  });

  test('serves with a script when the build made no page, and without a build when there is none', async () => {
    await write({ 'package.json': { scripts: { build: 'x', start: 'y' } } });
    expect((await build('.')).given).toEqual({
      kind: 'server',
      folder: '.',
      program: 'npm',
      script: 'start',
    });
    await write({ 'package.json': { scripts: { dev: 'x' } } });
    const { given, ran } = await build('.');
    expect(given).toMatchObject({ kind: 'server', script: 'dev' });
    expect(ran).toHaveLength(1);
  });

  test('says which step failed, and runs nothing after it', async () => {
    await write({ 'package.json': { scripts: { build: 'x', start: 'y' } } });
    const install = await build('.', () => Promise.resolve('failed'));
    expect(install.given).toEqual({ kind: 'failed', step: 'install', program: 'npm' });
    expect(install.ran).toHaveLength(1);
    const broken = await build('.', (_, given) =>
      Promise.resolve(given.includes('build') ? 'failed' : 'done'),
    );
    expect(broken.given).toEqual({ kind: 'failed', step: 'build', program: 'npm' });
    const missing = await build('.', () => Promise.resolve('missing'));
    expect(missing.given).toEqual({ kind: 'failed', step: 'program', program: 'npm' });
    await write({ 'node_modules/a/package.json': {} });
    const gone = await build('.', () => Promise.resolve('missing'));
    expect(gone.given).toEqual({ kind: 'failed', step: 'program', program: 'npm' });
  });

  test('says that packages come from a private registry when installing from one failed', async () => {
    const fails = () => Promise.resolve('failed' as const);
    await write({ 'package.json': { scripts: { build: 'x' } } });
    for (const [file, text] of [
      ['.npmrc', '@acme:registry=https://packages.example.com/\n'],
      ['.npmrc', 'registry = "https://packages.example.com"\n'],
      ['.yarnrc.yml', 'npmRegistryServer: "https://packages.example.com"\n'],
    ] as const) {
      await write({ [file]: text });
      expect((await build('.', fails)).given).toMatchObject({ step: 'registry' });
      await rm(join(top, file));
    }
    await write({ '.npmrc': 'registry=https://registry.npmjs.org/\nsave-exact=true\n' });
    expect((await build('.', fails)).given).toMatchObject({ step: 'install' });
  });

  test('says when nothing makes or serves a page', async () => {
    await write({ 'package.json': { scripts: { build: 'x' } } });
    expect((await build('.')).given).toEqual({ kind: 'failed', step: 'page', program: 'npm' });
    await write({ 'package.json': { scripts: { storybook: 'x' } } });
    expect((await build('.')).given).toMatchObject({ step: 'page' });
    await write({ 'package.json': '{' });
    expect((await build('.')).given).toMatchObject({ step: 'page' });
  });

  test('tries the package around one that makes no page, which a workspace builds it from', async () => {
    await write({
      'package.json': { scripts: { build: 'x' } },
      'package-lock.json': {},
      'packages/kit/package.json': { scripts: { build: 'x' } },
    });
    const { given, ran } = await build('packages/kit', async (_, given, where) => {
      if (where === '.' && given.includes('build')) await write({ 'app/dist/index.html': 'x' });
      if (given[0] === 'ci') await write({ 'node_modules/a/package.json': {} });
      return 'done';
    });
    expect(ran).toEqual([
      '.: npm ci --no-audit --no-fund',
      'packages/kit: npm run build',
      '.: npm run build',
    ]);
    expect(given).toMatchObject({ kind: 'files', root: 'app/dist' });
  });

  test('says what the package itself lacked when the ones around it make no page either', async () => {
    await write({
      'package.json': { scripts: {} },
      'kit/package.json': { scripts: { build: 'x' } },
      'kit/yarn.lock': '',
    });
    expect((await build('kit')).given).toEqual({ kind: 'failed', step: 'page', program: 'yarn' });
  });

  test('does not go around a package whose build failed', async () => {
    await write({
      'package.json': { scripts: { build: 'x' } },
      'kit/package.json': { scripts: { build: 'x' } },
    });
    const { given, ran } = await build('kit', (_, given) =>
      Promise.resolve(given.includes('build') ? 'failed' : 'done'),
    );
    expect(given).toMatchObject({ step: 'build' });
    expect(ran).toHaveLength(2);
  });

  test('says so when the copy has no such package, and runs nothing', async () => {
    expect(await build('gone')).toEqual({ given: { kind: 'gone' }, ran: [], said: [] });
  });
});
