import { describe, expect, test } from 'bun:test';
import { err, ok, type CallFailure, type Progress, type Retry } from '@edgar/core';
import { settlementOf } from '../../src/delivery/drain';

/**
 * Builds a failed send.
 * @param retry Whether retrying can help.
 * @param progress How far the send got.
 * @returns The failed outcome.
 */
function failed(retry: Retry, progress: Progress) {
  const failure: CallFailure = { kind: 'unavailable', retry, progress };
  return err(failure);
}

describe('settlementOf', () => {
  test('delivers a send that worked', () => {
    expect(settlementOf(ok(undefined), 1, 10)).toBe('delivered');
  });

  test.each([
    ['a temporary failure', 'temporary', 'not_sent', 'retrying'],
    [
      'a lost answer, which the next send reads back',
      'permanent',
      'sent_without_answer',
      'retrying',
    ],
    [
      'an unreadable answer after the call gave up its own retries',
      'exhausted',
      'bad_answer',
      'retrying',
    ],
    ['an answer the vendor refused in a way no row knows', 'permanent', 'bad_answer', 'dead'],
    ['a refusal', 'permanent', 'refused', 'dead'],
    ['a send never sent', 'permanent', 'not_sent', 'dead'],
  ] as const)('settles %s', (_case, retry, progress, settlement) => {
    expect(settlementOf(failed(retry, progress), 1, 10)).toBe(settlement);
  });

  test('gives up a retryable send once its attempts are spent', () => {
    expect(settlementOf(failed('temporary', 'not_sent'), 10, 10)).toBe('dead');
  });
});
