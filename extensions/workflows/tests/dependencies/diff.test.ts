import { describe, expect, test } from 'bun:test';
import { addedLines } from '../../src/dependencies/diff';

describe('addedLines', () => {
  test('numbers each added line as the new file has it, across hunks', () => {
    const diff = [
      'diff --git a/requirements.txt b/requirements.txt',
      'index 1111111..2222222 100644',
      '--- a/requirements.txt',
      '+++ b/requirements.txt',
      '@@ -1,3 +1,3 @@',
      ' numpy==2.1.0',
      '-av==19.0.2',
      '+av>19.0.2',
      ' pillow==11.0.0',
      '@@ -10,2 +10,3 @@ extra',
      ' requests==2.32.3',
      '+urllib3==2.2.3',
      ' idna==3.10',
    ].join('\n');
    expect(addedLines(diff).get('requirements.txt')).toEqual(new Set([2, 11]));
  });

  test('keeps files apart, counts a new file from its first line and gives a deleted file none', () => {
    const diff = [
      'diff --git a/go.mod b/go.mod',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/go.mod',
      '@@ -0,0 +1,2 @@',
      '+module example.com/app',
      '+require github.com/BurntSushi/toml v1.4.0',
      'diff --git a/package.json b/package.json',
      'deleted file mode 100644',
      '--- a/package.json',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-{}',
    ].join('\n');
    const added = addedLines(diff);
    expect(added.get('go.mod')).toEqual(new Set([1, 2]));
    expect(added.has('package.json')).toBe(false);
  });

  test('reads a line inside a hunk that starts with +++ as an added line, not a header', () => {
    const diff = [
      'diff --git a/notes.txt b/notes.txt',
      '--- a/notes.txt',
      '+++ b/notes.txt',
      '@@ -1 +1,2 @@',
      ' first',
      '+++ second',
    ].join('\n');
    expect(addedLines(diff).get('notes.txt')).toEqual(new Set([2]));
  });
});
