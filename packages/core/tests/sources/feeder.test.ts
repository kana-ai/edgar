import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { feedPosition, savedPosition, upstreamId } from '../../src/sources/feeder';
import { operationId } from '../../src/sources/tracker';

describe('source values', () => {
  it('refuses an empty upstream id', () => {
    expect(upstreamId.safeParse('').success).toBe(false);
    expect(upstreamId.safeParse('owner/repo#12').success).toBe(true);
  });

  it('bounds a feed position at 16 KiB, the bound the database keeps', () => {
    expect([
      feedPosition.safeParse('x'.repeat(16_384)).success,
      feedPosition.safeParse('x'.repeat(16_385)).success,
    ]).toEqual([true, false]);
  });

  it('reads a saved position, and starts fresh from one that is missing, not JSON or refused', () => {
    const Position = z.strictObject({ page: z.int() });
    const fresh = { page: 0 };
    const read = (text: string | null) =>
      savedPosition(Position, text === null ? null : feedPosition.parse(text), fresh);
    expect([read(null), read('not json'), read('{"page":"one"}'), read('{"page":3}')]).toEqual([
      fresh,
      fresh,
      fresh,
      { page: 3 },
    ]);
  });

  it('derives the same operation id for the same row and version, and another for the next version', () => {
    const row = '0b6f2f63-0f50-4a3c-9a43-4f1d27f6d1a1';
    expect(operationId(row, 1)).toBe(operationId(row, 1));
    expect(operationId(row, 1)).not.toBe(operationId(row, 2));
    expect(operationId(row, 1)).toMatch(/^[0-9a-f]{32}$/);
  });
});
