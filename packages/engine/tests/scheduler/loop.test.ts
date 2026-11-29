import { describe, expect, test } from 'bun:test';
import { laggingPasses } from '../../src/scheduler/loop';

const now = 1_000_000_000;
const fresh = {
  claim: now,
  reap: now,
  adopt: now,
  wake: now,
  outbox: now,
  owed: now,
  retention: now,
  daily: now,
};

describe('laggingPasses', () => {
  test('finds none when every pass succeeded just now', () => {
    expect(laggingPasses(fresh, now)).toEqual([]);
  });

  test('names each pass whose last success is older than its window, and only those', () => {
    expect(laggingPasses({ ...fresh, reap: now - 60_000, outbox: now - 60_000 }, now)).toEqual([
      'reap',
    ]);
    expect(laggingPasses({ ...fresh, wake: now - 11_000, owed: now - 700_000 }, now)).toEqual([
      'wake',
      'owed',
    ]);
  });
});
