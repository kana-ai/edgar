import { describe, expect, test } from 'bun:test';
import { pageCount, pageItems, rangeOf } from '#ui/navigation/pages';

describe('pageItems', () => {
  test('shows every page when there are seven or fewer', () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test('keeps seven places: a gap after the first pages, before the last, or on both sides', () => {
    expect(pageItems(2, 13)).toEqual([1, 2, 3, 4, 5, 'gap', 13]);
    expect(pageItems(4, 13)).toEqual([1, 2, 3, 4, 5, 'gap', 13]);
    expect(pageItems(6, 13)).toEqual([1, 'gap', 5, 6, 7, 'gap', 13]);
    expect(pageItems(10, 13)).toEqual([1, 'gap', 9, 10, 11, 12, 13]);
    expect(pageItems(13, 13)).toEqual([1, 'gap', 9, 10, 11, 12, 13]);
  });
});

describe('pageCount and rangeOf', () => {
  test('an empty list still has one page, and a partial last page counts', () => {
    expect([pageCount(0, 25), pageCount(25, 25), pageCount(26, 25)]).toEqual([1, 1, 2]);
  });

  test('says which rows a page shows, the last page cut at the total', () => {
    expect(rangeOf(1, 50, 312, 'runs')).toBe('1–50 of 312 runs');
    expect(rangeOf(7, 50, 312, 'runs')).toBe('301–312 of 312 runs');
    expect(rangeOf(1, 25, 1666, 'runs')).toBe('1–25 of 1,666 runs');
    expect(rangeOf(1, 25, 0, 'runs')).toBe('0 runs');
  });
});
