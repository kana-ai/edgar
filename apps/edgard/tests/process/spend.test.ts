import { microUsd } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { heldNotice } from '../../src/process/spend';

const now = new Date('2026-11-30T15:04:05Z');

/**
 * Builds the spend state of a workspace.
 * @param daily The daily cap and spend, in dollars.
 * @param monthly The monthly cap and spend, in dollars.
 * @returns The state, held when a cap is reached.
 */
function state(
  daily: readonly [number | undefined, number],
  monthly: readonly [number | undefined, number],
) {
  const window = ([cap, spent]: readonly [number | undefined, number]) => ({
    cap: cap === undefined ? undefined : microUsd.parse(cap * 1_000_000),
    spent: microUsd.parse(spent * 1_000_000),
  });
  const reached = [daily, monthly].some(([cap, spent]) => cap !== undefined && spent >= cap);
  return { daily: window(daily), monthly: window(monthly), held: reached };
}

describe('heldNotice', () => {
  test('says the daily cap holds new runs until midnight UTC, once a day', () => {
    expect(heldNotice(state([10, 12.345], [undefined, 40]), now)).toEqual({
      dedupeKey: 'health:spend:day:2026-11-30',
      summary:
        'The workspace reached its daily money cap, so EDGAR starts no new run until 00:00 UTC. Runs under way carry on. An Admin sees the spend on the Usage page.',
    });
  });

  test('names the monthly cap, once a month, when it is reached too', () => {
    expect(heldNotice(state([10, 12], [200, 200]), now)).toEqual({
      dedupeKey: 'health:spend:month:2026-11',
      summary:
        'The workspace reached its monthly money cap, so EDGAR starts no new run until 00:00 UTC on the first day of next month. Runs under way carry on. An Admin sees the spend on the Usage page.',
    });
  });

  test('says nothing while every cap has room', () => {
    expect(heldNotice(state([10, 9.99], [200, 50]), now)).toBeUndefined();
    expect(heldNotice(state([undefined, 900], [undefined, 900]), now)).toBeUndefined();
  });
});
