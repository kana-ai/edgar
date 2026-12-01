import { describe, expect, test } from 'bun:test';
import { microUsd, ok } from '@edgar/core';
import { backoffSeconds, canStart, defaultRetryPolicy } from '../../src/budget/budget';

const now = new Date('2026-11-28T10:00:00.000Z');
const later = new Date('2026-11-28T11:00:00.000Z');

describe('canStart', () => {
  test('refuses at exactly the cap and allows one micro-dollar below it', () => {
    const cap = microUsd.parse(5_000_000);
    expect(canStart({ cap, spent: cap, deadline: later }, now)).toMatchObject({
      ok: false,
      error: { code: 'error_run_budget_spent', message: 'The run has spent its budget.' },
    });
    expect(canStart({ cap, spent: microUsd.parse(4_999_999), deadline: later }, now)).toEqual(
      ok({ remaining: microUsd.parse(1) }),
    );
  });

  test('refuses once the deadline has passed, even with money left', () => {
    const budget = { cap: microUsd.parse(10), spent: microUsd.parse(0), deadline: now };
    expect(canStart(budget, now)).toMatchObject({
      ok: false,
      error: { code: 'error_run_deadline_passed', kind: 'rejected' },
    });
  });
});

describe('backoffSeconds', () => {
  test.each([1, 2, 3, 4, 5, 6])(
    'stays within the doubled ceiling at attempt %i and the next',
    (attempt) => {
      const ceiling = Math.min(30, 2 ** attempt);
      expect(backoffSeconds(attempt, defaultRetryPolicy, () => 0.999_999)).toBeLessThan(ceiling);
      expect(backoffSeconds(attempt + 1, defaultRetryPolicy, () => 0.999_999)).toBeLessThan(
        Math.min(30, 2 ** (attempt + 1)),
      );
      expect(backoffSeconds(attempt, defaultRetryPolicy, () => 0)).toBe(0);
    },
  );

  test('never overflows at attempt 1000', () => {
    expect(backoffSeconds(1000, defaultRetryPolicy, () => 0.5)).toBe(15);
    expect(
      backoffSeconds(
        1000,
        { attempts: 3, baseSeconds: 1, capSeconds: Number.MAX_SAFE_INTEGER },
        () => 1,
      ),
    ).toBe(2 ** 30);
  });
});
