import { describe, expect, test } from 'bun:test';
import { err, ok, type ProviderError } from '@edgar/core';
import { runTimeout, tallyOf } from '../../src/schedule/run';

const unavailable: ProviderError = {
  code: 'error_test_unavailable',
  kind: 'unavailable',
  message: 'nothing answered',
  fix: 'try again',
  retry: 'temporary',
  progress: 'sent_without_answer',
  provider: 'test',
  operation: 'schedule.run',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

describe('tallyOf', () => {
  test('counts every run and names each failed mount by its code', () => {
    expect(
      tallyOf([
        { mountId: 'first', outcome: ok(undefined) },
        { mountId: 'second', outcome: err(unavailable) },
        { mountId: 'third', outcome: ok(undefined) },
      ]),
    ).toEqual({
      ran: 3,
      failed: 1,
      failures: [{ mountId: 'second', code: 'error_test_unavailable' }],
    });
    expect(tallyOf([])).toEqual({ ran: 0, failed: 0, failures: [] });
  });
});

describe('runTimeout', () => {
  test('gives a run a minute by default, and never more than its period', () => {
    expect(runTimeout({ everyMinutes: 10 })).toBe(60_000);
    expect(runTimeout({ everyMinutes: 10 }, 5_000)).toBe(5_000);
    expect(runTimeout({ everyMinutes: 1 }, 120_000)).toBe(60_000);
  });
});
