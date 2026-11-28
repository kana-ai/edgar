import { describe, expect, test } from 'bun:test';
import { ansiParts, hasAnsi, stripAnsi } from '#ui/data-display/log-ansi';

describe('ansiParts', () => {
  test('reads colour and bold codes into styled runs and resets them', () => {
    expect(ansiParts('\x1b[1;31mFAIL\x1b[0m tests/a.test.ts')).toEqual([
      { text: 'FAIL', tone: 'red', bold: true, dim: false },
      { text: ' tests/a.test.ts', tone: undefined, bold: false, dim: false },
    ]);
  });

  test('maps bright colours and the first 16 of 256 colours, and keeps others in the line colour', () => {
    expect(
      ansiParts('\x1b[92mok\x1b[38;5;3mwarn\x1b[38;5;200mpink\x1b[38;2;1;2;3mrgb').map(
        (part) => part.tone,
      ),
    ).toEqual(['green', 'yellow', undefined, undefined]);
  });

  test('drops cursor moves and window titles, never leaving an escape in the text', () => {
    const parts = ansiParts('\x1b[2K\x1b]0;title\x07done\x1b[1A');
    expect(parts.map((part) => part.text).join('')).toBe('done');
    expect(parts.some((part) => part.text.includes('\x1b'))).toBe(false);
  });

  test('keeps markup as plain text', () => {
    expect(ansiParts('\x1b[32m<b>hi</b>').map((part) => part.text)).toEqual(['<b>hi</b>']);
  });
});

describe('stripAnsi and hasAnsi', () => {
  test('removes every escape and tells lines that hold one', () => {
    expect([stripAnsi('\x1b[33mwarn\x1b[39m: slow'), hasAnsi('plain'), hasAnsi('\x1b[0m')]).toEqual(
      ['warn: slow', false, true],
    );
  });
});
