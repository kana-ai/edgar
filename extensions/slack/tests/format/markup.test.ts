import { describe, expect, test } from 'bun:test';
import { link } from '../../src/format/markup';

describe('link', () => {
  test('links a safe address', () => {
    expect(link('https://example.com/a?b=1', 'text')).toBe('<https://example.com/a?b=1|text>');
  });

  test.each(['https://example.com/a>b', 'https://example.com/<b', 'https://example.com/a|b'])(
    'shows only the text when the address %s would break the markup',
    (url) => {
      expect(link(url, 'text')).toBe('text');
    },
  );
});
