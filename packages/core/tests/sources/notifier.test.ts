import { describe, expect, test } from 'bun:test';
import { healthStates, type HealthState } from '../../src/sources/notifier';

const every = {
  started: true,
  stopped: true,
  unhealthy: true,
  paused: true,
  budget: true,
  daily: true,
  test: true,
  key: true,
} as const satisfies Record<HealthState, true>;

describe('healthStates', () => {
  test('lists every health state once', () => {
    const listed: readonly string[] = [...healthStates].toSorted();
    expect(listed).toEqual(Object.keys(every).toSorted());
  });
});
