import { describe, expect, test } from 'bun:test';
import { inside } from '../../src/git/inside';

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
