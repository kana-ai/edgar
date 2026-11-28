import { describe, expect, test } from 'bun:test';
import { anchorIn, followAfter, fullIn } from '#ui/data-display/log-state';
import { LINE_HEIGHT } from '#ui/data-display/log-window';

describe('followAfter', () => {
  test('within two lines of the end the pane is at its end and keeps following', () => {
    expect(followAfter(0)).toEqual({ atEnd: true, keep: true });
    expect(followAfter(LINE_HEIGHT * 2)).toEqual({ atEnd: true, keep: true });
  });

  test('a reader who scrolled up stops following', () => {
    expect(followAfter(LINE_HEIGHT * 2 + 1)).toEqual({ atEnd: false, keep: false });
  });
});

describe('anchorIn', () => {
  test('reads the line anchor of a hash, decoded', () => {
    expect(anchorIn('#review-round-2-14')).toBe('review-round-2-14');
    expect(anchorIn('#build%2D3')).toBe('build-3');
  });

  test('an empty hash names no line', () => {
    expect([anchorIn(''), anchorIn('#')]).toEqual([undefined, undefined]);
  });
});

describe('fullIn', () => {
  test('only a history entry the log marked is full screen', () => {
    expect(fullIn({ __NA: true, edgarLog: 'full' })).toBe(true);
    expect([fullIn(null), fullIn({ edgarLog: 'other' }), fullIn('full')]).toEqual([
      false,
      false,
      false,
    ]);
  });
});
