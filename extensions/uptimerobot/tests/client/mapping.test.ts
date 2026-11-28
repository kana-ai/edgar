import { describe, expect, test } from 'bun:test';
import { resetOf, uptimeFailure } from '../../src/client/mapping';

const call = { operation: 'incidents.list', target: undefined };

describe('uptimeFailure', () => {
  test.each([
    ['000-003', 403, 'error_uptimerobot_denied', 'permanent', 'refused'],
    ['000-004', 404, 'error_uptimerobot_not_found', 'permanent', 'refused'],
    ['000-005', 401, 'error_uptimerobot_unauthenticated', 'permanent', 'refused'],
    ['000-006', 403, 'error_uptimerobot_denied', 'permanent', 'refused'],
    ['000-012', 400, 'error_uptimerobot_invalid', 'permanent', 'refused'],
    ['000-014', 429, 'error_uptimerobot_rate_limited', 'temporary', 'refused'],
    ['000-015', 503, 'error_uptimerobot_unavailable', 'temporary', 'bad_answer'],
    ['000-017', 502, 'error_uptimerobot_unavailable', 'temporary', 'bad_answer'],
    ['000-018', 503, 'error_uptimerobot_unavailable', 'temporary', 'bad_answer'],
    ['000-019', 504, 'error_uptimerobot_unavailable', 'temporary', 'sent_without_answer'],
    ['003-005', 401, 'error_uptimerobot_unauthenticated', 'permanent', 'refused'],
    ['003-008', 403, 'error_uptimerobot_denied', 'permanent', 'refused'],
  ])('maps the documented code %s to %s', (vendorCode, status, code, retry, progress) => {
    expect(
      uptimeFailure(call, { status, vendorCode, reset: undefined, cause: undefined }),
    ).toMatchObject({
      code,
      retry,
      progress,
      vendorCode,
      provider: 'uptimerobot',
    });
  });

  test.each([
    [301, 'error_uptimerobot_redirected', 'permanent', 'refused'],
    [400, 'error_uptimerobot_invalid', 'permanent', 'refused'],
    [401, 'error_uptimerobot_unauthenticated', 'permanent', 'refused'],
    [403, 'error_uptimerobot_denied', 'permanent', 'refused'],
    [404, 'error_uptimerobot_not_found', 'permanent', 'refused'],
    [429, 'error_uptimerobot_rate_limited', 'temporary', 'refused'],
    [500, 'error_uptimerobot_unavailable', 'temporary', 'bad_answer'],
    [502, 'error_uptimerobot_unavailable', 'temporary', 'bad_answer'],
    [503, 'error_uptimerobot_unavailable', 'temporary', 'bad_answer'],
    [504, 'error_uptimerobot_unavailable', 'temporary', 'sent_without_answer'],
  ])('maps status %p to %s', (status, code, retry, progress) => {
    expect(
      uptimeFailure(call, { status, vendorCode: undefined, reset: undefined, cause: undefined }),
    ).toMatchObject({
      code,
      retry,
      progress,
    });
  });

  test('leaves code 000-013 to the status: a 500 is temporary', () => {
    expect(
      uptimeFailure(call, {
        status: 500,
        vendorCode: '000-013',
        reset: undefined,
        cause: undefined,
      }),
    ).toMatchObject({
      code: 'error_uptimerobot_unavailable',
      retry: 'temporary',
    });
  });

  test.each([
    ['code 000-013 with a 413', 413, '000-013'],
    ['a new code with an unclassified status', 418, '099-001'],
    ['an unclassified status', 418, undefined],
  ])('maps %s to unexpected and permanent', (_case, status, vendorCode) => {
    expect(
      uptimeFailure(call, { status, vendorCode, reset: undefined, cause: undefined }),
    ).toMatchObject({
      code: 'error_uptimerobot_unexpected',
      kind: 'internal',
      retry: 'permanent',
      progress: 'bad_answer',
    });
  });

  test('falls back to the status for a code it does not list', () => {
    expect(
      uptimeFailure(call, {
        status: 403,
        vendorCode: '009-005',
        reset: undefined,
        cause: undefined,
      }),
    ).toMatchObject({
      code: 'error_uptimerobot_denied',
      vendorCode: '009-005',
    });
  });
});

describe('resetOf', () => {
  const now = Date.parse('2026-11-28T10:00:00Z');

  test.each([
    ['seconds', '30', now + 30_000],
    ['an HTTP date', 'Sat, 28 Nov 2026 10:01:00 GMT', now + 60_000],
    ['more than an hour', '99999', now + 3_600_000],
    ['words', 'soon', undefined],
  ])('reads %s', (_case, header, expected) => {
    expect(resetOf(new Headers({ 'retry-after': header }), now)).toBe(expected);
  });
});
