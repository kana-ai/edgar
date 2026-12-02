import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { built, type Run } from '../../src/program/build.ts';
import type { Built, Lines } from '../../src/program/shapes.ts';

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
 * @param stories The story files to show, none for its pages.
 * @param lines The lines its project sets.
 * @returns What it gave, the commands it ran, and what it said before each.
 */
async function build(
  folder: string,
  answer: Run = () => Promise.resolve('done'),
  stories: readonly string[] = [],
  lines: Lines = { prepare: null, serve: null },
) {
  const ran: string[] = [];
  const said: Built[] = [];
  const run: Run = async (program, given, where) => {
    ran.push(`${where}: ${[program, ...given].join(' ')}`);
    return answer(program, given, where);
  };
  const say = (before: Built): Promise<void> => {
    said.push(before);
    return Promise.resolve();
  };
  const given = await built(top, { folder, stories, lines }, run, say);
  return { given, ran, said };
}

describe('built', () => {
  test('installs, builds and gives the folder the build made', async () => {
    await write({ 'app/package.json': { scripts: { build: 'x' } }, 'pnpm-lock.yaml': '' });
    const { given, ran, said } = await build('app', async (_, given) => {
      if (given.includes('build')) await write({ 'app/dist/index.html': 'x' });
      return 'done';
    });
    expect(ran).toEqual([
      '.: pnpm install --frozen-lockfile --config.strict-dep-builds=false',
      'app: pnpm run build',
    ]);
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

  test('prepares what Yarn 2 and later installed or found, which it does not do by itself', async () => {
    await write({
      'app/package.json': { scripts: { build: 'x' } },
      'package.json': { scripts: { prepare: 'y' } },
      'yarn.lock': '',
    });
    expect((await build('app')).ran[1]).toBe('app: yarn run build');
    await write({ '.yarnrc.yml': 'nodeLinker: node-modules' });
    const { ran } = await build('app');
    expect(ran.slice(0, 3)).toEqual([
      '.: yarn install --frozen-lockfile',
      '.: yarn run prepare',
      'app: yarn run build',
    ]);
    await write({ 'node_modules/a/package.json': {} });
    expect((await build('app')).ran[0]).toBe('.: yarn run prepare');
    const fails: Run = (_, given) => Promise.resolve(given.includes('prepare') ? 'failed' : 'done');
    const broken = await build('app', fails);
    expect(broken.given).toEqual({ kind: 'failed', step: 'build', program: 'yarn' });
    expect(broken.ran).toHaveLength(1);
    await write({
      'other/package.json': { scripts: { build: 'x', prepare: 'y' } },
      'other/.yarnrc.yml': '',
      'other/pnpm-lock.yaml': '',
    });
    expect((await build('other')).ran).toEqual([
      'other: pnpm install --frozen-lockfile --config.strict-dep-builds=false',
      'other: pnpm run build',
    ]);
    await write({ 'package.json': {} });
    expect((await build('app')).ran[0]).toBe('app: yarn run build');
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

  test('builds the stories, and names those of the files', async () => {
    await write({
      'app/package.json': { scripts: { build: 'x', 'build-storybook': 'y' } },
      'app/a/index.json': {},
      'app/a/iframe.html': 'x',
    });
    const { given, ran } = await build(
      'app',
      async (_, given) => {
        const told = { id: 'a--one', importPath: './a.stories.ts', type: 'story' };
        if (given.includes('build-storybook'))
          await write({
            'app/b/iframe.html': 'x',
            'app/book/index.json': { entries: { a: told } },
            'app/book/iframe.html': 'x',
            'app/book/index.html': 'x',
          });
        return 'done';
      },
      ['app/a.stories.ts'],
    );
    expect(ran.at(-1)).toBe('app: npm run build-storybook');
    expect(ran).toHaveLength(2);
    expect(given).toEqual({ kind: 'stories', root: 'app/book', stories: ['a--one'] });
  });

  test('says which step of the stories failed, and that a copy tells none yet', async () => {
    const stories = ['a.stories.ts'];
    await write({ 'package.json': { scripts: { 'build-storybook': 'y' } } });
    const done: Run = () => Promise.resolve('done');
    expect((await build('.', done, stories)).given).toMatchObject({ step: 'page' });
    const fails: Run = (_, given) =>
      Promise.resolve(given.includes('build-storybook') ? 'failed' : 'done');
    expect((await build('.', fails, stories)).given).toMatchObject({ step: 'build' });
    await write({ 'package.json': { scripts: { build: 'x' } } });
    const none = await build('.', done, stories);
    expect(none.given).toEqual({ kind: 'gone' });
    expect(none.ran).toEqual([]);
  });
});

describe('built with the lines of a project', () => {
  const done: Run = () => Promise.resolve('done');

  test('prepares with its line in place of the install and the build, and finds what that made', async () => {
    await write({ 'app/package.json': { scripts: { build: 'x' } }, 'package-lock.json': '' });
    const makes: Run = async () => {
      await write({ 'app/out/index.html': 'x' });
      return 'done';
    };
    const lines = { prepare: 'make ready', serve: null };
    const { given, ran, said } = await build('app', makes, [], lines);
    expect(ran).toEqual(['app: /bin/sh -c make ready']);
    expect(given).toMatchObject({ kind: 'files', root: 'app/out' });
    expect(said).toEqual([{ kind: 'failed', step: 'prepare', program: 'sh' }]);
  });

  test('serves with its line, whatever was made', async () => {
    await write({ 'app/package.json': { scripts: { start: 'x' } } });
    const lines = { prepare: 'make ready', serve: 'make serve' };
    const makes: Run = async () => {
      await write({ 'app/out/index.html': 'x' });
      return 'done';
    };
    expect((await build('app', makes, [], lines)).given).toEqual({
      kind: 'server',
      folder: 'app',
      program: 'sh',
      script: 'make serve',
    });
  });

  test('installs and builds as the package does when only a serving line is set', async () => {
    await write({ 'app/package.json': { scripts: { build: 'x' } }, 'app/package-lock.json': '' });
    const lines = { prepare: null, serve: 'make serve' };
    const { given, ran } = await build('app', done, [], lines);
    expect(ran).toEqual(['app: npm ci --no-audit --no-fund', 'app: npm run build']);
    expect(given).toMatchObject({ kind: 'server', program: 'sh' });
    const broken = await build('app', () => Promise.resolve('failed'), [], lines);
    expect(broken.given).toMatchObject({ kind: 'failed', step: 'install', program: 'npm' });
  });

  test('runs nothing before it serves a folder with no package', async () => {
    await write({ 'app/a.html': 'x' });
    const { given, ran } = await build('app', done, [], { prepare: null, serve: 'make serve' });
    expect(ran).toEqual([]);
    expect(given).toMatchObject({ kind: 'server', script: 'make serve' });
  });

  test('serves with a script of the package when only a preparing line is set and it makes no page', async () => {
    await write({ 'app/package.json': { scripts: { start: 'x' } }, 'app/yarn.lock': '' });
    const lines = { prepare: 'make ready', serve: null };
    expect((await build('app', done, [], lines)).given).toEqual({
      kind: 'server',
      folder: 'app',
      program: 'yarn',
      script: 'start',
    });
  });

  test('says that its line failed, that nothing serves a page, and that the copy has no such folder', async () => {
    await write({ 'app/a.html': 'x' });
    const lines = { prepare: 'make ready', serve: null };
    const failed = await build('app', () => Promise.resolve('failed'), [], lines);
    expect(failed.given).toEqual({ kind: 'failed', step: 'prepare', program: 'sh' });
    expect((await build('app', done, [], lines)).given).toMatchObject({ step: 'page' });
    const gone = await build('other', done, [], lines);
    expect(gone.given).toEqual({ kind: 'gone' });
    expect(gone.ran).toEqual([]);
  });
});
