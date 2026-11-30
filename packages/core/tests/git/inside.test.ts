import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { inside, normalised } from '../../src/git/inside';

const root = '/work/checkout';

describe('inside', () => {
  test.each([
    ['a file at the top', 'README.md'],
    ['a nested file', 'src/git/paths.ts'],
    ['a path that comes back inside', 'src/../lib/index.ts'],
    ['a leading ./', './src/index.ts'],
    ['a name that only starts with dots', '..config/file'],
    ['a name that only contains .git', 'docs/.github/workflow.yml'],
  ])('accepts %s', (_case, path) => {
    expect(inside(root, path)).toBe(true);
  });

  test.each([
    ['an empty path', ''],
    ['the root itself', '.'],
    ['the root after normalising', 'src/..'],
    ['an absolute path', '/etc/passwd'],
    ['a drive path', 'C:/Windows/system.ini'],
    ['a drive path behind ./', './C:/Windows/system.ini'],
    ['a drive path that climbs back', 'C:/../etc/passwd'],
    ['a climb hidden by a backslash in a name', 'a\\b/../../outside.txt'],
    ['a parent escape', '../outside.txt'],
    ['an escape after normalising', 'src/../../outside.txt'],
    ['a backslash escape', 'src\\..\\..\\outside.txt'],
    ['a NUL', 'src/a\0b.ts'],
    ['the .git folder', '.git/config'],
    ['.git in upper case', '.GIT/hooks/pre-commit'],
    ['a nested .git', 'vendor/lib/.Git/HEAD'],
    ['.git with a trailing dot', '.git./config'],
    ['.git with trailing dots and spaces', 'src/.git. . /config'],
    ['.git behind a backslash', 'vendor\\.git\\config'],
  ])('refuses %s', (_case, path) => {
    expect(inside(root, path)).toBe(false);
  });

  test('reads a long segment of spaces and dots in linear time', () => {
    const started = performance.now();
    expect(inside(root, `docs/${' . '.repeat(100_000)}x`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('normalised', () => {
  test('keeps a backslash as part of a name, as Linux reads it', () => {
    expect(normalised(root, 'certs/x\\y')).toBe('certs/x\\y');
    expect(normalised(root, './a\\b')).toBe('a\\b');
  });
});

describe('normalised, for any path built from risky segments', () => {
  const segment = fc.constantFrom('..', '.', '', '.git', '.GiT. ', 'a', 'b c', 'C:', '\\', '\0');
  const path = fc
    .tuple(fc.array(segment, { maxLength: 8 }), fc.constantFrom('/', '\\'))
    .map(([segments, separator]) => segments.join(separator));

  test('returns undefined or a relative path that stays inside and out of .git, read either way', () => {
    fc.assert(
      fc.property(path, (candidate) => {
        const kept = normalised(root, candidate);
        if (kept === undefined) return;
        expect(kept.length).toBeGreaterThan(0);
        expect(kept).not.toMatch(/^([/]|[A-Za-z]:)/);
        expect(kept.includes('\0')).toBe(false);
        for (const part of kept.split('/')) {
          expect(part).not.toBe('..');
          expect(part).not.toMatch(/^\.git[. ]*$/i);
        }
        expect(normalised(root, kept.replaceAll('\\', '/'))).toBeDefined();
      }),
    );
  });

  test('gives the same path when read again', () => {
    fc.assert(
      fc.property(path, (candidate) => {
        const kept = normalised(root, candidate);
        if (kept !== undefined) expect(normalised(root, kept)).toBe(kept);
      }),
    );
  });

  test('refuses any path that first climbs above the checkout', () => {
    fc.assert(
      fc.property(path, (candidate) => {
        expect(normalised(root, `../../../${candidate}`)).toBeUndefined();
      }),
    );
  });
});
