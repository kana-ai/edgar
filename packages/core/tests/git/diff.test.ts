import { describe, expect, test } from 'bun:test';
import { diffGitPath, diffHeaderPath } from '../../src/git/diff';

describe('diffHeaderPath', () => {
  test.each([
    ['a plain new name', '+++ b/src/a.ts', 'src/a.ts'],
    ['a plain old name', '--- a/src/a.ts', 'src/a.ts'],
    ['a name with a space, which git ends with a tab', '+++ b/my file.ts\t', 'my file.ts'],
    ['a non-ASCII name git quotes as octal bytes', '+++ "b/caf\\303\\251.ts"', 'café.ts'],
    ['a name with a tab, which git always quotes', '--- "a/one\\ttwo.ts"', 'one\ttwo.ts'],
    ['a name with a quote and a backslash', '+++ "b/say \\"hi\\" \\\\ x.ts"', 'say "hi" \\ x.ts'],
    ['a name with a newline', '+++ "b/two\\nlines.ts"', 'two\nlines.ts'],
  ])('reads %s', (_case, line, path) => {
    expect(diffHeaderPath(line)).toBe(path);
  });

  test('reads no path from the empty side of an added or deleted file, nor from any other line', () => {
    expect(
      ['--- /dev/null', '+++ /dev/null', '+added', 'diff --git a/x b/x', '@@ -1 +1 @@'].map(
        diffHeaderPath,
      ),
    ).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe('diffGitPath', () => {
  test.each([
    ['a plain name', 'diff --git a/src/a.ts b/src/a.ts', 'src/a.ts'],
    ['a name with spaces', 'diff --git a/my b/file.ts b/my b/file.ts', 'my b/file.ts'],
    ['a non-ASCII name', 'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"', 'café.ts'],
    ['a name with a tab', 'diff --git "a/one\\ttwo.ts" "b/one\\ttwo.ts"', 'one\ttwo.ts'],
  ])('reads %s from the header of a file whose sides agree', (_case, line, path) => {
    expect(diffGitPath(line)).toBe(path);
  });

  test('reads no path from a header whose sides differ, nor from any other line', () => {
    expect(['diff --git a/old.ts b/new.ts', '+++ b/a.ts', 'diff --git x'].map(diffGitPath)).toEqual(
      [undefined, undefined, undefined],
    );
  });
});
