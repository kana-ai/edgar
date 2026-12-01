import { describe, expect, test } from 'bun:test';
import { resolveHref, withParams } from '#ui/screens/document/links';

describe('resolveHref', () => {
  test('a query link merges into the current query and keeps the other names', () => {
    expect(resolveHref('?page=2', 'tab=releases&page=1')).toBe('?tab=releases&page=2');
  });

  test('an empty value drops its name', () => {
    expect(resolveHref('?mode=', 'view=notes&mode=edit')).toBe('?view=notes');
  });

  test('a page link and an outside link stay as they are', () => {
    expect(resolveHref('/runs/R-1', 'tab=releases')).toBe('/runs/R-1');
    expect(resolveHref('https://example.com/a?b=1', 'tab=releases')).toBe(
      'https://example.com/a?b=1',
    );
  });
});

describe('withParams', () => {
  test('leaves a lone ? when nothing is left', () => {
    expect(withParams('q=invoice', [['q', '']])).toBe('?');
  });
});
