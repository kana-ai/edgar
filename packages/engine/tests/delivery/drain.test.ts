import { describe, expect, test } from 'bun:test';
import { err, ok, type CallFailure, type Progress, type Retry } from '@edgar/core';
import { retryDelaySeconds, settlementOf } from '../../src/delivery/drain';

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

describe('retryDelaySeconds', () => {
  const most = () => 1;
  const now = Date.parse('2026-11-29T12:00:00Z');

  /**
   * Builds a rate limit the vendor said lasts some seconds.
   * @param seconds How long the vendor asked to wait.
   * @returns The failed outcome.
   */
  function limited(seconds: number) {
    const failure: CallFailure = {
      kind: 'rate_limited',
      retry: 'temporary',
      progress: 'refused',
      retryAt: new Date(now + seconds * 1000),
    };
    return err(failure);
  }

  test('backs off on its own when the vendor gave no time', () => {
    expect(retryDelaySeconds(failed('temporary', 'refused'), 1, most, now)).toBe(10);
  });

  test.each([
    ['as long as the vendor asked when that is longer', 1800, 1800],
    ['an hour when the vendor asked for longer', 86_400, 3600],
    ['the backoff when the vendor asked for less', 1, 10],
    ['the backoff when the vendor time has passed', -60, 10],
  ])('waits %s', (_case, seconds, wait) => {
    expect(retryDelaySeconds(limited(seconds), 1, most, now)).toBe(wait);
  });
});
