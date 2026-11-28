import { describe, expect, test } from 'bun:test';
import { microUsd, ok } from '@edgar/core';
import { budgetSpend, costOf, ownSpend } from '../../src/cost/ledger';
import { priceAt, type Price } from '../../src/cost/prices';
import type { Usage } from '../../src/port/types';

const january: Price = {
  id: 'p1',
  model: 'claude-sonnet-5-5',
  effectiveAt: new Date('2026-01-01T00:00:00Z'),
  inputMicroUsdPerMtok: 3_000_000,
  cacheReadMicroUsdPerMtok: 300_000,
  cacheWriteMicroUsdPerMtok: 3_750_000,
  outputMicroUsdPerMtok: 15_000_000,
};
const november: Price = {
  ...january,
  id: 'p2',
  effectiveAt: new Date('2026-11-28T00:00:00Z'),
  inputMicroUsdPerMtok: 2_000_000,
  cacheReadMicroUsdPerMtok: 100_000,
  cacheWriteMicroUsdPerMtok: 2_500_000,
  outputMicroUsdPerMtok: 10_000_000,
};
const usage: Usage = {
  model: 'claude-sonnet-5-5',
  inputTokens: 1_000,
  outputTokens: 500,
  cacheReadTokens: 10_000,
  cacheWriteTokens: 2_000,
  complete: true,
};

describe('priceAt', () => {
  test.each([
    ['2026-06-01T00:00:00Z', 'p1'],
    ['2026-11-28T00:00:00Z', 'p2'],
    ['2026-12-01T00:00:00Z', 'p2'],
  ])('uses the dated row in force at %s', (at, id) => {
    expect(priceAt([november, january], 'claude-sonnet-5-5', new Date(at))).toMatchObject({
      ok: true,
      value: { id },
    });
  });

  test('has no price before the first row or for another model', () => {
    expect(priceAt([january], 'claude-sonnet-5-5', new Date('2025-12-31T00:00:00Z'))).toMatchObject(
      {
        ok: false,
        error: { code: 'error_price_missing' },
      },
    );
    expect(priceAt([january], 'gpt-5.5', new Date('2026-06-01T00:00:00Z'))).toMatchObject({
      ok: false,
      error: { code: 'error_price_missing' },
    });
  });
});

describe('costOf', () => {
  test('prices every token field in whole micro-dollars, cache included', () => {
    expect(costOf('r1', usage, january)).toEqual(ok(microUsd.parse(21_000)));
    expect(costOf('r1', usage, november)).toEqual(ok(microUsd.parse(13_000)));
  });

  test('rounds a fraction of a micro-dollar up', () => {
    expect(
      costOf(
        'r2',
        { ...usage, inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        november,
      ),
    ).toEqual(ok(microUsd.parse(2)));
  });

  test('refuses a cost that is not a safe integer', () => {
    expect(
      costOf('r3', { ...usage, outputTokens: Number.MAX_SAFE_INTEGER }, november),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_cost_overflow' },
    });
  });
});

describe('spend', () => {
  const lines = [
    { sessionId: 'parent', costMicroUsd: 100 },
    { sessionId: 'child', costMicroUsd: 40 },
    { sessionId: 'grandchild', costMicroUsd: 2 },
    { sessionId: 'other', costMicroUsd: 1_000 },
  ];
  const parents = new Map<string, string | null>([
    ['parent', null],
    ['child', 'parent'],
    ['grandchild', 'child'],
    ['other', null],
  ]);

  test("a session's own spend is only its own rows", () => {
    expect([ownSpend(lines, 'parent'), ownSpend(lines, 'child')]).toEqual([100, 40]);
  });

  test("a child's spend also counts against its delegating session", () => {
    expect([
      budgetSpend(lines, parents, 'parent'),
      budgetSpend(lines, parents, 'child'),
      budgetSpend(lines, parents, 'other'),
    ]).toEqual([142, 42, 1_000]);
  });

  test('a delegation cycle ends', () => {
    const looping = new Map<string, string | null>([
      ['a', 'b'],
      ['b', 'a'],
    ]);
    expect(budgetSpend([{ sessionId: 'a', costMicroUsd: 5 }], looping, 'c')).toBe(0);
  });
});
