import { describe, expect, test } from 'bun:test';
import { FetchRefused } from '@edgar/core';
import { get } from '../../src/client/rest';
import { googleFailure } from '../../src/client/mapping';
import { fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;
const target = 'projects/acme-edgar/secrets/edgar-probe';

/**
 * Sends one access call answered by the given response.
 * @param answer The response or error.
 * @returns The result.
 */
async function call(answer: Response | Error) {
  const fake = replay([answer]);
  return get(
    {
      operation: 'secret.access',
      target,
      fetch: fake.fetch,
      url: `https://secretmanager.googleapis.com/v1/${target}/versions/latest:access`,
      headers: {},
      budget: 65_536,
    },
    signal,
  );
}

describe('googleFailure', () => {
  test.each([
    ['denied', 'error_google_secret_denied', 'denied', 'PERMISSION_DENIED', 'permanent', 'refused'],
    [
      'unauthenticated',
      'error_google_secret_unauthenticated',
      'unauthenticated',
      'UNAUTHENTICATED',
      'permanent',
      'refused',
    ],
    ['missing', 'error_google_secret_not_found', 'not_found', 'NOT_FOUND', 'permanent', 'refused'],
    [
      'disabled',
      'error_google_secret_version_disabled',
      'not_found',
      'FAILED_PRECONDITION',
      'permanent',
      'refused',
    ],
    [
      'invalid',
      'error_google_secret_invalid',
      'invalid',
      'INVALID_ARGUMENT',
      'permanent',
      'refused',
    ],
    [
      'exhausted',
      'error_google_secret_rate_limited',
      'rate_limited',
      'RESOURCE_EXHAUSTED',
      'temporary',
      'refused',
    ],
    [
      'unavailable',
      'error_google_secret_unavailable',
      'unavailable',
      'UNAVAILABLE',
      'temporary',
      'bad_answer',
    ],
    [
      'deadline',
      'error_google_secret_unavailable',
      'unavailable',
      'DEADLINE_EXCEEDED',
      'temporary',
      'sent_without_answer',
    ],
    [
      'internal',
      'error_google_secret_unavailable',
      'unavailable',
      'INTERNAL',
      'temporary',
      'bad_answer',
    ],
  ])('maps the %s answer to %s', async (name, code, kind, vendorCode, retry, progress) => {
    expect(await call(await fixture(`errors/${name}`))).toMatchObject({
      ok: false,
      error: {
        code,
        kind,
        vendorCode,
        retry,
        progress,
        provider: 'google-cloud-secret-manager',
        operation: 'secret.access',
        target,
      },
    });
  });

  test('maps the HTML 404 of a path Google does not route to not found, with no vendor code', async () => {
    expect(await call(await fixture('errors/unrouted'))).toMatchObject({
      ok: false,
      error: {
        code: 'error_google_secret_not_found',
        retry: 'permanent',
        vendorCode: undefined,
        cause: { status: 404 },
      },
    });
  });

  test('keeps the vendor error as the cause', async () => {
    expect(await call(await fixture('errors/denied'))).toMatchObject({
      ok: false,
      error: { cause: { status: 403, error: { error: { status: 'PERMISSION_DENIED' } } } },
    });
  });

  test.each([
    [400, 'error_google_secret_invalid', 'permanent', 'refused'],
    [401, 'error_google_secret_unauthenticated', 'permanent', 'refused'],
    [403, 'error_google_secret_denied', 'permanent', 'refused'],
    [404, 'error_google_secret_not_found', 'permanent', 'refused'],
    [429, 'error_google_secret_rate_limited', 'temporary', 'refused'],
    [500, 'error_google_secret_unavailable', 'temporary', 'bad_answer'],
    [502, 'error_google_secret_unavailable', 'temporary', 'bad_answer'],
    [503, 'error_google_secret_unavailable', 'temporary', 'bad_answer'],
    [504, 'error_google_secret_unavailable', 'temporary', 'sent_without_answer'],
  ])('maps a bare status %p to %s', async (status, code, retry, progress) => {
    expect(await call(new Response('<html>busy</html>', { status }))).toMatchObject({
      ok: false,
      error: { code, retry, progress, vendorCode: undefined },
    });
  });

  test.each([
    ['an unknown status', 418, undefined],
    ['an unknown vendor code', 409, 'ABORTED'],
    ['a near-miss code', 418, 'NOT_FOUNDS'],
    ['a prototype key as code', 418, 'constructor'],
  ])('maps %s to unexpected and permanent', (_case, status, vendorCode) => {
    expect(
      googleFailure({ operation: 'secret.access', target }, status, vendorCode, undefined),
    ).toMatchObject({
      code: 'error_google_secret_unexpected',
      kind: 'internal',
      retry: 'permanent',
      vendorCode,
    });
  });

  test('maps a redirect to unexpected and never follows it', async () => {
    const fake = replay([
      new Response(null, { status: 302, headers: { location: 'https://example.com/' } }),
    ]);
    const result = await get(
      {
        operation: 'secret.access',
        target,
        fetch: fake.fetch,
        url: 'https://secretmanager.googleapis.com/v1/x:access',
        headers: {},
        budget: 1024,
      },
      signal,
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'error_google_secret_unexpected', retry: 'permanent' },
    });
    expect(fake.sent.map((sent) => [sent.method, sent.redirect])).toEqual([['GET', 'manual']]);
  });

  test('maps a refused fetch to a permanent refusal and a network error to temporary', async () => {
    const refused = new FetchRefused('fetch refused');
    expect(await call(refused)).toMatchObject({
      ok: false,
      error: { code: 'error_google_secret_fetch_refused', progress: 'not_sent' },
    });
    expect(await call(new TypeError('network down'))).toMatchObject({
      ok: false,
      error: {
        code: 'error_google_secret_unavailable',
        retry: 'temporary',
        progress: 'sent_without_answer',
      },
    });
  });

  test('maps a 200 that is not JSON to a bad answer', async () => {
    expect(await call(new Response('nope', { status: 200 }))).toMatchObject({
      ok: false,
      error: { code: 'error_google_secret_bad_answer', retry: 'permanent' },
    });
  });
});
