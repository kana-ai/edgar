import { describe, expect, test } from 'bun:test';
import { retryAtOf } from '../../src/errors/provider';

const now = Date.parse('2026-11-29T12:00:00Z');

describe('retryAtOf', () => {
  test.each([
    ['120', '2026-11-29T12:02:00.000Z'],
    [' 0 ', '2026-11-29T12:00:00.000Z'],
    ['Sun, 29 Nov 2026 12:10:00 GMT', '2026-11-29T12:10:00.000Z'],
  ])('reads %p as %p', (text, at) => {
    expect(retryAtOf(new Headers({ 'retry-after': text }), now)?.toISOString()).toBe(at);
  });

  test.each(['', 'soon', '-5', '1.5'])('reads %p as no time', (text) => {
    expect(retryAtOf(new Headers({ 'retry-after': text }), now)).toBeUndefined();
  });

  test('reads no header as no time', () => {
    expect(retryAtOf(new Headers(), now)).toBeUndefined();
  });
});
