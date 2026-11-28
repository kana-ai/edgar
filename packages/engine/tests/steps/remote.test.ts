import { describe, expect, test } from 'bun:test';
import { callLimit } from '../../src/steps/remote';
import { callCapSeconds } from '../../src/store/leases';

describe('callLimit', () => {
  test('keeps a short call well inside the lease, and never past what is left of it', () => {
    expect(callLimit(60_000, undefined)).toBe(callCapSeconds * 1000);
    expect(callLimit(4_000, undefined)).toBe(4_000);
  });

  test('lets a step that declares its own limit run past the short call cap, under the renewed lease', () => {
    expect(callLimit(20_000, 3600)).toBe(3_600_000);
  });
});
