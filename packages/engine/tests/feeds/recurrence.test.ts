import { describe, expect, test } from 'bun:test';
import { seenOf } from '../../src/feeds/recurrence';

describe('seenOf', () => {
  test('keeps a fingerprint without NUL and clipped to 200 bytes, and leaves out an empty one', () => {
    const nul = String.fromCodePoint(0);
    expect(seenOf({ fingerprint: `a${nul}b` })).toEqual({ fingerprint: 'ab' });
    expect(seenOf({ fingerprint: 'é'.repeat(150) }).fingerprint).toBe('é'.repeat(100));
    expect(seenOf({ fingerprint: nul })).toEqual({});
  });
});
