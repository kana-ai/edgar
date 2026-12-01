import { describe, expect, test } from 'bun:test';
import { spendLine } from '../../src/handlers/facts';

describe('spendLine', () => {
  const run = { spent_micro_usd: 1_234_567, budget_micro_usd: 5_000_000 };

  test('tells an asker who may see costs the spend and the cap', () => {
    expect(spendLine(run, true)).toBe('Spent $1.23 of its $5.00 cap.');
  });

  test('tells an asker who may not see costs only whether the run reached its cap', () => {
    expect([
      spendLine(run, false),
      spendLine({ ...run, spent_micro_usd: 5_000_000 }, false),
    ]).toEqual(['It has not reached its spending cap.', 'It reached its spending cap.']);
  });
});
