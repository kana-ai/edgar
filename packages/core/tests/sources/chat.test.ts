import { describe, expect, test } from 'bun:test';
import { askedBy, askedLine } from '../../src/sources/chat';

describe('askedLine and askedBy', () => {
  test('reads back who asked from the last line of a card filed from chat', () => {
    const body = `Fix the export button.\n\n${askedLine('ana@example.com')}`;
    expect(askedBy(body)).toBe('ana@example.com');
    expect(askedBy(`${body}\n`)).toBe('ana@example.com');
  });

  test('reads the line a tracker turned into a mail link', () => {
    expect(askedBy('Fix it.\n\nAsked in chat by [ana@example.com](mailto:ana@example.com).')).toBe(
      'ana@example.com',
    );
  });

  test.each([
    ['no line', 'Fix it.'],
    ['the line before other text', 'Asked in chat by ana@example.com.\n\nFix it.'],
    ['a link to another address', 'Asked in chat by [ana@example.com](mailto:eve@example.com).'],
    ['no address', 'Asked in chat by somebody.'],
  ])('reads nobody from %s', (_case, body) => {
    expect(askedBy(body)).toBeUndefined();
  });
});
