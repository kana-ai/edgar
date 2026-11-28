import { describe, expect, test } from 'bun:test';
import { backoffCapMilliseconds, backoffDelay } from '../../src/transaction/backoff';

describe('backoffDelay', () => {
  test('stays under a cap that doubles from 25 ms', () => {
    expect([1, 2, 3].map((attempt) => backoffDelay(attempt, () => 1))).toEqual([25, 50, 100]);
    expect(backoffDelay(1, () => 0)).toBe(0);
  });

  test('never passes one second, even at attempt 1000', () => {
    expect(backoffDelay(7, () => 1)).toBe(backoffCapMilliseconds);
    expect(backoffDelay(1000, () => 1)).toBe(backoffCapMilliseconds);
  });
});
