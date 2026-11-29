import { describe, expect, expectTypeOf, test } from 'bun:test';
import { protectedPaths, recordedPaths, type RecordedPaths } from '../../src/git/paths';

const recorded: RecordedPaths = {
  root: '/work/checkout',
  paths: ['src/a.ts', 'src/b.ts', 'README.md'],
};

describe('recordedPaths', () => {
  test('returns the changed paths that were recorded', () => {
    expect(recordedPaths(recorded, ['src/a.ts', './README.md'])).toEqual({
      ok: true,
      value: ['src/a.ts', 'README.md'],
    });
  });

  test('returns nothing when nothing changed', () => {
    expect(recordedPaths(recorded, [])).toEqual({ ok: true, value: [] });
  });

  test('refuses with every changed path that was not recorded', () => {
    expect(recordedPaths(recorded, ['src/a.ts', 'dist/bundle.js', 'coverage/lcov.info'])).toEqual({
      ok: false,
      error: ['dist/bundle.js', 'coverage/lcov.info'],
    });
  });

  test('refuses a changed path outside the checkout even when it was recorded', () => {
    const loose: RecordedPaths = { root: '/work/checkout', paths: ['../x', '.git/config', '.'] };
    expect(recordedPaths(loose, ['../x', '.git/config', '.'])).toEqual({
      ok: false,
      error: ['../x', '.git/config', '.'],
    });
  });

  test('takes explicit path lists only, so "everything" cannot be asked for', () => {
    type Changed = Parameters<typeof recordedPaths>[1];
    expectTypeOf<Changed>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<RecordedPaths['paths']>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<'all'>().not.toExtend<Changed>();
    expectTypeOf<true>().not.toExtend<Changed>();
    expectTypeOf<{ readonly all: true }>().not.toExtend<RecordedPaths>();
  });
});

describe('protectedPaths', () => {
  const root = '/work/checkout';
  const globs = ['certs/**', 'include/generated.h', '*.override.toml'];

  test('lists the paths a glob matches, relative to the checkout, in their order', () => {
    expect(
      protectedPaths(root, globs, [
        'src/a.ts',
        'certs/ca/root.pem',
        './include/generated.h',
        'local.override.toml',
      ]),
    ).toEqual(['certs/ca/root.pem', 'include/generated.h', 'local.override.toml']);
  });

  test('reads an absolute path inside the checkout as relative to it', () => {
    expect(
      protectedPaths(root, globs, ['/work/checkout/certs/key.pem', '/work/checkout/src/a.ts']),
    ).toEqual(['certs/key.pem']);
  });

  test('never matches a path outside the checkout, a nested match of a top-level glob, or anything with no globs', () => {
    expect(
      protectedPaths(root, globs, [
        '/elsewhere/certs/key.pem',
        '../certs/key.pem',
        'src/local.override.toml',
      ]),
    ).toEqual([]);
    expect(protectedPaths(root, [], ['certs/key.pem'])).toEqual([]);
  });
});
