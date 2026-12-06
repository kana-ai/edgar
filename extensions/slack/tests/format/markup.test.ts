import { describe, expect, test } from 'bun:test';
import { link } from '../../src/format/markup';

describe('link', () => {
  test('links a safe address', () => {
    expect(link('https://example.com/a?b=1', 'text')).toBe('<https://example.com/a?b=1|text>');
  });

  test('keeps the link and percent-encodes `<`, `>` and `|` in the address, so it cannot break the markup', () => {
    expect(link('https://example.com/a?b=x|y<z>', 'text')).toBe(
      '<https://example.com/a?b=x%7Cy%3Cz%3E|text>',
    );
  });
});
