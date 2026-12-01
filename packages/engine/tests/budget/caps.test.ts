import { describe, expect, test } from 'bun:test';
import { microUsd } from '@edgar/core';
import { runBudgetOf, spendCapsOf } from '../../src/budget/caps';

describe('spendCapsOf', () => {
  test('turns the dollars of [limits] into micro-dollars and keeps an absent cap absent', () => {
    expect(spendCapsOf({ daily_usd: 12.345678, monthly_usd: undefined })).toEqual({
      daily: microUsd.parse(12_345_678),
      monthly: undefined,
    });
  });
});

describe('runBudgetOf', () => {
  test('turns run_usd into micro-dollars, and gives a run the largest cap without one', () => {
    expect([runBudgetOf({ run_usd: 12.5 }), runBudgetOf({})]).toEqual([
      microUsd.parse(12_500_000),
      microUsd.parse(Number.MAX_SAFE_INTEGER),
    ]);
  });
});
