import { describe, expect, test } from 'bun:test';
import { leaseSeconds, mayStart } from '../../src/feeds/due';

describe('mayStart', () => {
  const bounds = { limit: 50, seconds: 60, budget: 15 };

  test('leases a batch of 50 for its 750-second budget, one 60-second worst check and a 15-second margin', () => {
    expect(leaseSeconds(bounds)).toBe(825);
  });

  test('starts a check only while a worst check and the margin are left on the lease', () => {
    const startedAt = 1_000_000;
    const last = startedAt + 750_000;
    expect([mayStart(bounds, startedAt, last), mayStart(bounds, startedAt, last + 1)]).toEqual([
      true,
      false,
    ]);
  });
});
