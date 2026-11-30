import { describe, expect, test } from 'bun:test';
import { diffLines, diffOf, numstatOf } from '../../src/handlers/changes';

const unified = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,3 +10,3 @@ export function a() {',
  ' const keep = 1;',
  '-const old = 2;',
  '+const next = 2;',
  ' const tail = 3;',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('diffLines', () => {
  test('numbers hunk lines from the hunk header and drops the headers', () => {
    expect(diffLines(unified)).toEqual([
      { kind: 'context', number: 10, text: 'const keep = 1;' },
      { kind: 'remove', number: 11, text: 'const old = 2;' },
      { kind: 'add', number: 11, text: 'const next = 2;' },
      { kind: 'context', number: 12, text: 'const tail = 3;' },
    ]);
  });

  test('reads nothing from an empty diff', () => {
    expect(diffLines('')).toEqual([]);
  });
});

describe('diffOf', () => {
  test('cuts the line count and a long line, and says so', () => {
    const lines = Array.from({ length: 20_001 }, (_, number) => ({
      kind: 'add' as const,
      number,
      text: number === 0 ? 'w'.repeat(5000) : 'x',
    }));
    const diff = diffOf('big.txt', lines);
    expect([diff.truncated, diff.lines.length, diff.lines[0]?.text.length]).toEqual([
      true,
      20_000,
      4000,
    ]);
  });

  test('redacts key shapes in diff lines', () => {
    const key = `sk-ant-${'d'.repeat(30)}`;
    const diff = diffOf('src/a.ts', [{ kind: 'add', number: 1, text: `const key = '${key}';` }]);
    expect(diff.lines).toEqual([{ kind: 'add', number: 1, text: "const key = '[redacted]';" }]);
  });
});

describe('numstatOf', () => {
  test('reads the lines each path added and removed, a binary file as 0 and 0, and a path with a tab or a newline whole', () => {
    const text = [
      '12\t3\tsrc/a.ts',
      '-\t-\tassets/logo.png',
      '1\t0\tdocs/odd\tname\nhere.md',
      '',
    ].join('\0');
    expect([...numstatOf(text)]).toEqual([
      ['src/a.ts', { added: 12, removed: 3 }],
      ['assets/logo.png', { added: 0, removed: 0 }],
      ['docs/odd\tname\nhere.md', { added: 1, removed: 0 }],
    ]);
  });

  test('reads nothing from an empty diff', () => {
    expect(numstatOf('').size).toBe(0);
  });
});
