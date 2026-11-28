import { describe, expect, test } from 'bun:test';
import {
  USAGE,
  USAGE_LIMIT_REACHED,
  USAGE_LIVE,
  USAGE_NEAR_LIMIT,
  USAGE_NOV_25,
} from '#ui/screens/fixtures/index';

const sum = (rows: readonly { cents: number }[]): number =>
  rows.reduce((total, r) => total + r.cents, 0);

/** The design board asserts these sums; the fixtures must keep them, so every page shows one ledger. */
describe('usage fixtures', () => {
  test('days, stages and models each add up to the month', () => {
    expect(USAGE.budget.monthCents).toBe(184630);
    expect(sum(USAGE.days)).toBe(184630);
    expect(sum(USAGE.stages)).toBe(184630);
    expect(sum(USAGE.models)).toBe(184630);
    expect(sum(USAGE.days.slice(22))).toBe(41280);
  });

  test('the near and reached months add today on top of the same base', () => {
    expect(sum(USAGE_NEAR_LIMIT.days)).toBe(USAGE_NEAR_LIMIT.budget.monthCents);
    expect(USAGE_LIMIT_REACHED.budget.monthCents).toBe(195694);
    expect(sum(USAGE_LIMIT_REACHED.stages)).toBe(195694);
    expect(USAGE_LIMIT_REACHED.held).toHaveLength(5);
  });

  test("today's live runs and hours both make the $41.20 Home shows", () => {
    const { runs } = USAGE_LIVE;
    if (runs.kind !== 'live') throw new Error('the live fixture lists live runs');
    const settled = runs.rows.reduce((total, r) => total + r.settledCents, 0) + runs.rest.cents;
    const estimated = runs.rows.reduce((total, r) => total + r.estimateCents, 0);
    expect(runs.rest.cents).toBe(610);
    expect(settled + estimated).toBe(4120);
    expect(estimated).toBe(USAGE_LIVE.budget.todayEstimateCents);
    expect(USAGE_LIVE.chart.bars.reduce((total, b) => total + b.value, 0)).toBe(4120);
  });

  test('a drilled day sums to its bar, and the export leaves out only the estimate', () => {
    expect(sum(USAGE_NOV_25)).toBe(8410);
    expect(USAGE.days.find((d) => d.key === '2026-11-25')?.cents).toBe(8410);
    expect(USAGE.budget.monthCents - USAGE.budget.todayEstimateCents).toBe(184305);
  });
});
