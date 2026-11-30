import { describe, expect, test } from 'bun:test';
import {
  badAnswerError,
  notSentError,
  providerError,
  retryAtOf,
  unansweredError,
} from '../../src/errors/provider';
import { FetchRefused } from '../../src/extension/guard';
import type { Problem } from '../../src/result/problem';

const now = Date.parse('2026-11-29T12:00:00Z');

describe('retryAtOf', () => {
  test.each([
    ['120', '2026-11-29T12:02:00.000Z'],
    [' 0 ', '2026-11-29T12:00:00.000Z'],
    ['Sun, 29 Nov 2026 12:10:00 GMT', '2026-11-29T12:10:00.000Z'],
  ])('reads %p as %p', (text, at) => {
    expect(retryAtOf(new Headers({ 'retry-after': text }), now)?.toISOString()).toBe(at);
  });

  test.each(['', 'soon', '-5', '1.5'])('reads %p as no time', (text) => {
    expect(retryAtOf(new Headers({ 'retry-after': text }), now)).toBeUndefined();
  });

  test('reads no header as no time', () => {
    expect(retryAtOf(new Headers(), now)).toBeUndefined();
  });
});

const found: Problem = {
  code: 'error_acme_unavailable',
  kind: 'unavailable',
  message: 'Acme did not answer.',
  fix: 'Try again later.',
};
const refused: Problem = {
  code: 'error_acme_fetch_refused',
  kind: 'internal',
  message: 'The host refused the fetch.',
  fix: 'Declare the host.',
};
const call = { operation: 'items.list', target: 'acme/one', read: true };
const where = { provider: 'acme', operation: 'items.list', target: 'acme/one' };

describe('providerError', () => {
  test('keeps the problem, the facts and only the operation and target of the call', () => {
    const retryAt = new Date(now);
    const cause = new Error('boom');
    expect(
      providerError('acme', found, call, {
        retry: 'temporary',
        progress: 'refused',
        vendorCode: '429',
        cause,
        retryAt,
      }),
    ).toStrictEqual({
      ...found,
      retry: 'temporary',
      progress: 'refused',
      vendorCode: '429',
      cause,
      retryAt,
      ...where,
    });
  });
});

describe('notSentError', () => {
  test('is permanent and never sent, with the detail as its cause', () => {
    expect(notSentError('acme', found, call, 'detail')).toStrictEqual({
      ...found,
      retry: 'permanent',
      progress: 'not_sent',
      vendorCode: undefined,
      cause: 'detail',
      ...where,
    });
  });

  test('keeps an undefined cause when given none', () => {
    expect(notSentError('acme', found, call)).toStrictEqual({
      ...found,
      retry: 'permanent',
      progress: 'not_sent',
      vendorCode: undefined,
      cause: undefined,
      ...where,
    });
  });
});

describe('badAnswerError', () => {
  test('is a permanent bad answer', () => {
    expect(badAnswerError('acme', found, call, 'shape')).toStrictEqual({
      ...found,
      retry: 'permanent',
      progress: 'bad_answer',
      vendorCode: undefined,
      cause: 'shape',
      ...where,
    });
  });
});

describe('unansweredError', () => {
  test('turns a fetch the host refused into the refused problem, permanent and never sent', () => {
    const cause = new FetchRefused('ftp://example.com');
    expect(
      unansweredError('acme', call, cause, { refused, unavailable: found, retry: 'temporary' }),
    ).toStrictEqual({
      ...refused,
      retry: 'permanent',
      progress: 'not_sent',
      vendorCode: undefined,
      cause,
      ...where,
    });
  });

  test.each(['temporary', 'permanent'] as const)(
    'turns no answer into the unavailable problem, %p and maybe sent',
    (retry) => {
      const cause = new Error('timed out');
      expect(
        unansweredError('acme', call, cause, { refused, unavailable: found, retry }),
      ).toStrictEqual({
        ...found,
        retry,
        progress: 'sent_without_answer',
        vendorCode: undefined,
        cause,
        ...where,
      });
    },
  );
});
