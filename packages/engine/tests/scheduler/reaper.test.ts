import { describe, expect, test } from 'bun:test';
import { reapTarget } from '../../src/scheduler/reaper';
import { callCapSeconds } from '../../src/store/leases';

describe('reapTarget', () => {
  test('cancels a run whose cancel was requested, whatever its budget', () => {
    expect(
      reapTarget({ cancelRequested: true, internalRetries: 5, charged: true }, () => 0.5),
    ).toEqual({
      to: 'cancelled',
    });
  });

  test('requeues below the crash budget no sooner than a lapsed call could still run, and parks at the budget', () => {
    expect(
      reapTarget({ cancelRequested: false, internalRetries: 1, charged: true }, () => 0.5),
    ).toEqual({
      to: 'pending',
      afterSeconds: callCapSeconds,
    });
    expect(
      reapTarget({ cancelRequested: false, internalRetries: 2, charged: true }, () => 0.5),
    ).toEqual({
      to: 'parked',
    });
  });

  test('requeues, and never parks, a run at the budget whose worker charged the crash to another run', () => {
    expect(
      reapTarget({ cancelRequested: false, internalRetries: 2, charged: false }, () => 0.5),
    ).toEqual({
      to: 'pending',
      afterSeconds: callCapSeconds,
    });
  });
});
