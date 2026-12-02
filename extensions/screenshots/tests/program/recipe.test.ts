import { describe, expect, test } from 'bun:test';
import { installOf, outputOf, scriptsOf } from '../../src/program/recipe.ts';

/**
 * Lists files with the mark each has.
 * @param files The files; one with a `+` at its end was written again.
 * @returns The marks.
 */
function marks(...files: readonly string[]): ReadonlyMap<string, string> {
  return new Map(
    files.map((file) => (file.endsWith('+') ? [file.slice(0, -1), 'new'] : [file, 'old'])),
  );
}

describe('installOf', () => {
  test('installs with the lockfile nearest the folder, and the manager that wrote it', () => {
    for (const [lock, program] of [
      ['package-lock.json', 'npm'],
      ['npm-shrinkwrap.json', 'npm'],
      ['pnpm-lock.yaml', 'pnpm'],
      ['yarn.lock', 'yarn'],
      ['bun.lock', 'bun'],
      ['bun.lockb', 'bun'],
    ] as const) {
      expect(installOf([lock, 'apps/web/package.json'], 'apps/web')).toMatchObject({
        root: '.',
        program,
      });
      expect(installOf([lock, `apps/web/${lock}`], 'apps/web')).toMatchObject({ root: 'apps/web' });
    }
  });

  test('never changes a lockfile, and installs with npm where there is none', () => {
    expect(installOf(['package-lock.json'], '.').arguments[0]).toBe('ci');
    for (const lock of ['yarn.lock', 'bun.lock'])
      expect(installOf([lock], '.').arguments).toEqual(['install', '--frozen-lockfile']);
    expect(installOf(['pnpm-lock.yaml'], '.').arguments).toEqual([
      'install',
      '--frozen-lockfile',
      '--config.strict-dep-builds=false',
    ]);
    expect(installOf(['app/package.json', 'other/yarn.lock'], 'app')).toEqual({
      root: 'app',
      program: 'npm',
      arguments: ['install', '--no-audit', '--no-fund', '--no-package-lock'],
    });
  });
});

describe('scriptsOf', () => {
  test('builds with build, and serves with start, else preview, else dev', () => {
    expect(scriptsOf({ scripts: { build: 'x', start: 'y', preview: 'z', dev: 'w' } })).toEqual({
      build: true,
      serve: 'start',
    });
    expect(scriptsOf({ scripts: { build: 'x', preview: 'z', dev: 'w' } })).toEqual({
      build: true,
      serve: 'preview',
    });
    expect(scriptsOf({ scripts: { dev: 'w' } })).toEqual({ build: false, serve: 'dev' });
    expect(scriptsOf({ scripts: { storybook: 'w' } })).toEqual({ build: false, serve: undefined });
  });

  test('takes a package without scripts, or that is none, as one with nothing to run', () => {
    for (const value of [undefined, 1, {}, { scripts: 1 }, { scripts: { build: 1 } }])
      expect(scriptsOf(value)).toEqual({ build: false, serve: undefined });
  });
});

describe('outputOf', () => {
  test('takes the folder the build wrote an index page in, not the one it was made from', () => {
    const before = marks('app/index.html', 'app/src/main.tsx');
    const after = marks(
      'app/index.html',
      'app/src/main.tsx',
      'app/dist/index.html+',
      'app/dist/a.js+',
      'app/generated.js+',
    );
    expect(outputOf(before, after, 'app')).toEqual({
      root: 'app/dist',
      entries: ['index.html'],
      single: true,
    });
  });

  test('takes a folder written again over one that was there', () => {
    const after = marks('dist/index.html+');
    expect(outputOf(marks('dist/index.html'), after, '.')).toMatchObject({ root: 'dist' });
    expect(outputOf(after, after, '.')).toBeUndefined();
  });

  test('takes the topmost one, and one inside the folder before one outside it', () => {
    const before = marks('app/package.json');
    const shallow = marks('app/a/b/index.html+', 'app/z/index.html+');
    expect(outputOf(before, shallow, 'app')).toMatchObject({ root: 'app/z' });
    const nested = marks('app/dist/a/index.html+', 'app/dist/index.html+');
    expect(outputOf(before, nested, 'app')).toEqual({
      root: 'app/dist',
      entries: ['index.html', 'a/index.html'],
      single: false,
    });
    const both = marks('coverage/index.html+', 'app/out/web/index.html+');
    expect(outputOf(before, both, 'app')).toMatchObject({ root: 'app/out/web' });
    expect(outputOf(before, marks('dist/apps/app/index.html+'), 'app')).toMatchObject({
      root: 'dist/apps/app',
    });
  });

  test('takes the folder of an index page that was there when the build wrote its scripts below', () => {
    const before = marks('app/public/index.html', 'app/src/a.ts');
    const after = marks('app/public/index.html', 'app/src/a.ts', 'app/public/js/bundle.js+');
    expect(outputOf(before, after, 'app')).toMatchObject({ root: 'app/public' });
  });

  test('finds nothing when the build wrote no page and nothing below one', () => {
    const before = marks('docs/index.html', 'src/a.ts');
    const after = marks('docs/index.html', 'src/a.ts', 'lib/a.js+');
    expect(outputOf(before, after, '.')).toBeUndefined();
  });

  test('calls a site single when its one page does not count an error page', () => {
    const one = outputOf(marks(), marks('dist/index.html+', 'dist/404.html+'), '.');
    expect(one).toEqual({ root: 'dist', entries: ['index.html', '404.html'], single: true });
  });

  test('starts from at most forty pages', () => {
    const many = Array.from({ length: 60 }, (_, index) => `dist/p${index}.html+`);
    expect(outputOf(marks(), marks('dist/index.html+', ...many), '.')?.entries).toHaveLength(40);
  });
});
