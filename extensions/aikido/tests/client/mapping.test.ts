import { describe, expect, test } from 'bun:test';
import { aikidoFailure, resetOf } from '../../src/client/mapping';

const call = { operation: 'issues.export', target: undefined };

describe('aikidoFailure', () => {
  test.each([
    ['invalid_client', 400, 'error_aikido_unauthenticated', 'permanent'],
    ['invalid_request', 400, 'error_aikido_unauthenticated', 'permanent'],
    ['unsupported_grant_type', 400, 'error_aikido_invalid', 'permanent'],
  ])('maps the documented OAuth error %s to %s', (vendorCode, status, code, retry) => {
    expect(
      aikidoFailure(call, { status, vendorCode, reset: undefined, cause: undefined }),
    ).toMatchObject({
      code,
      retry,
      vendorCode,
      progress: 'refused',
      provider: 'aikido',
    });
  });

  test.each([
    [301, 'error_aikido_redirected', 'permanent', 'refused'],
    [400, 'error_aikido_invalid', 'permanent', 'refused'],
    [401, 'error_aikido_unauthenticated', 'permanent', 'refused'],
    [403, 'error_aikido_denied', 'permanent', 'refused'],
    [404, 'error_aikido_not_found', 'permanent', 'refused'],
    [429, 'error_aikido_rate_limited', 'temporary', 'refused'],
    [500, 'error_aikido_unavailable', 'temporary', 'bad_answer'],
    [502, 'error_aikido_unavailable', 'temporary', 'bad_answer'],
    [503, 'error_aikido_unavailable', 'temporary', 'bad_answer'],
    [504, 'error_aikido_unavailable', 'temporary', 'sent_without_answer'],
  ])('maps status %p to %s', (status, code, retry, progress) => {
    expect(
      aikidoFailure(call, { status, vendorCode: undefined, reset: undefined, cause: undefined }),
    ).toMatchObject({ code, retry, progress });
  });

  test.each([
    ['an unclassified status', 418, undefined],
    ['a prototype key as code', 418, 'constructor'],
  ])('maps %s to unexpected and permanent', (_case, status, vendorCode) => {
    expect(
      aikidoFailure(call, { status, vendorCode, reset: undefined, cause: undefined }),
    ).toMatchObject({
      code: 'error_aikido_unexpected',
      kind: 'internal',
      retry: 'permanent',
      progress: 'bad_answer',
    });
  });

  test('names the reset time in the rate limit problem', () => {
    const reset = Date.parse('2026-11-28T10:00:30Z');
    const error = aikidoFailure(call, {
      status: 429,
      vendorCode: undefined,
      reset,
      cause: undefined,
    });
    expect(error.message).toContain('2026-11-28T10:00:30.000Z');
  });
});

describe('resetOf', () => {
  const now = Date.parse('2026-11-28T10:00:00Z');

  test.each([
    ['seconds', '30', now + 30_000],
    ['zero seconds', '0', now],
    ['an HTTP date', 'Sat, 28 Nov 2026 10:01:00 GMT', now + 60_000],
    ['a date in the past', 'Sat, 28 Nov 2026 09:00:00 GMT', now],
    ['more than an hour', '99999', now + 3_600_000],
    ['words', 'soon', undefined],
    ['an empty header', '', undefined],
  ])('reads %s', (_case, header, expected) => {
    expect(resetOf(new Headers({ 'retry-after': header }), now)).toBe(expected);
  });

  test('reads nothing when the header is missing', () => {
    expect(resetOf(new Headers(), now)).toBeUndefined();
  });
});
