import { describe, expect, test } from 'bun:test';
import { printProblems } from '../../src/commands/terminal';

describe('printProblems', () => {
  test('writes each problem with its fix and its code', () => {
    const failed: string[] = [];
    const output = { print: () => {}, fail: (line: string) => failed.push(line) };
    printProblems(
      [
        {
          code: 'error_preset_invalid',
          kind: 'invalid',
          message: 'The preset is bad.',
          fix: 'Fix it.',
        },
      ],
      output,
    );
    expect(failed).toEqual(['The preset is bad.\nfix: Fix it.\ncode: error_preset_invalid']);
  });
});
