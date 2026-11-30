import { describe, expect, test } from 'bun:test';
import { microUsd } from '@edgar/core';
import { spendCapsOf } from '../../src/budget/caps';

describe('spendCapsOf', () => {
  test('turns the dollars of [limits] into micro-dollars and keeps an absent cap absent', () => {
    expect(spendCapsOf({ daily_usd: 12.345678, monthly_usd: undefined })).toEqual({
      daily: microUsd.parse(12_345_678),
      monthly: undefined,
    });
  });
});
