import { describe, expect, test } from 'bun:test';
import { numbered, parseRange, splitLines } from '../../src/code/lines';

describe('splitLines', () => {
  test('drops only the empty line after a final newline', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\n\n')).toEqual(['a', '']);
    expect(splitLines('')).toEqual([]);
  });
});

describe('parseRange', () => {
  test('reads a-b and a single line', () => {
    expect(parseRange('2-4', 10)).toEqual({ ok: true, value: { start: 2, end: 4 } });
    expect(parseRange('7', 10)).toEqual({ ok: true, value: { start: 7, end: 7 } });
  });

  test('stops an end past the last line at the last line', () => {
    expect(parseRange('8-500', 10)).toEqual({ ok: true, value: { start: 8, end: 10 } });
  });

  test('refuses what is not a range, a reversed range, line 0 and a start past the end', () => {
    for (const text of ['x', '3-', '-3', '4-2', '0-2', '1-2-3', '11-12'])
      expect(parseRange(text, 10).ok).toBe(false);
  });
});

describe('numbered', () => {
  test('prints each line with its number, right-aligned to the widest', () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
    expect(numbered(lines, { start: 9, end: 10 })).toBe(' 9  line 9\n10  line 10');
  });
});
