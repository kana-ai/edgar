import { describe, expect, test } from 'bun:test';
import { diffLines } from '#ui/screens/config-edit/diff-lines';

describe('diffLines', () => {
  test('puts the removal before its replacement, both at the new line number', () => {
    const diff = diffLines('a\nb\nc', 'a\nB\nc', 1);
    expect(diff.lines).toEqual([
      { kind: 'context', number: 1, text: 'a' },
      { kind: 'remove', number: 2, text: 'b' },
      { kind: 'add', number: 2, text: 'B' },
    ]);
    expect([diff.added, diff.removed]).toEqual([1, 1]);
  });

  test('keeps only the asked-for context before each block', () => {
    const diff = diffLines('1\n2\n3\n4', '1\n2\n3\n4\n5', 2);
    expect(diff.lines.map((line) => line.text)).toEqual(['3', '4', '5']);
    expect(diffLines('1\n2', '1\n2\n3', 0).lines).toEqual([{ kind: 'add', number: 3, text: '3' }]);
  });

  test('finds nothing in an unchanged file', () => {
    expect(diffLines('same\nfile', 'same\nfile')).toEqual({ lines: [], added: 0, removed: 0 });
  });
});
