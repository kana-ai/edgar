import { describe, expect, test } from 'bun:test';
import { addedLines } from '#ui/screens/document/blocks/compare';

describe('addedLines', () => {
  test('marks the lines the second text adds, by their place in it', () => {
    expect([...addedLines('- a\n- b', '- a\n- new\n- b')]).toEqual([1]);
  });

  test('a line said twice counts twice, and a blank line is never marked', () => {
    expect([...addedLines('- a', '- a\n\n- a')]).toEqual([2]);
  });

  test('a changed line is marked whole', () => {
    expect([...addedLines('- a key.', '- a key. Update first.')]).toEqual([0]);
  });
});
