import { describe, expect, test } from 'bun:test';
import { post } from '../../src/client/rest';
import { googleFailure } from '../../src/client/mapping';
import { fixture, replay } from '../fixtures/replay';

const signal = new AbortController().signal;

/**
 * Sends one call answered by the given response.
 * @param answer The response or error.
 * @returns The result.
 */
async function call(answer: Response | Error) {
  const fake = replay([answer]);
  const request = { operation: 'entries.list', target: undefined, fetch: fake.fetch };
  return post(
    {
      ...request,
      url: 'https://logging.googleapis.com/v2/entries:list',
      headers: {},
      body: '{}',
      budget: 65_536,
    },
    signal,
  );
}

describe('googleFailure', () => {
  test.each([
    ['errors/exhausted', 'error_google_logging_rate_limited', 'RESOURCE_EXHAUSTED', 'temporary'],
    ['errors/denied', 'error_google_logging_denied', 'PERMISSION_DENIED', 'permanent'],
    ['errors/invalid', 'error_google_logging_invalid', 'INVALID_ARGUMENT', 'permanent'],
    [
      'errors/unauthenticated',
      'error_google_logging_unauthenticated',
      'UNAUTHENTICATED',
      'permanent',
    ],
    ['token/refused', 'error_google_logging_unauthenticated', 'invalid_grant', 'permanent'],
  ])('maps the documented %s answer to %s, keeping %s', async (name, code, vendorCode, retry) => {
    expect(await call(await fixture(name))).toMatchObject({
      ok: false,
      error: {
        code,
        vendorCode,
        retry,
        progress: 'refused',
        provider: 'google-cloud-logging',
        operation: 'entries.list',
      },
    });
  });

  test.each([
    [500, 'temporary', 'bad_answer'],
    [502, 'temporary', 'bad_answer'],
    [503, 'temporary', 'bad_answer'],
    [504, 'temporary', 'sent_without_answer'],
    [429, 'temporary', 'refused'],
  ])('maps a bare status %p to %s', async (status, retry, progress) => {
    expect(await call(new Response('<html>busy</html>', { status }))).toMatchObject({
      ok: false,
      error: { retry, progress, vendorCode: undefined },
    });
  });

  test.each([
    ['an unknown status', 418, undefined],
    ['a near-miss code', 418, 'INVALID_ARGUMENTS'],
    ['a prototype key as code', 418, 'constructor'],
    ['a redirect', 302, undefined],
  ])('maps %s to unexpected and permanent', (_case, status, vendorCode) => {
    expect(
      googleFailure(
        { operation: 'entries.list', target: undefined },
        status,
        vendorCode,
        undefined,
      ),
    ).toMatchObject({
      code: 'error_google_logging_unexpected',
      retry: 'permanent',
    });
  });

  test('maps a refused fetch to a permanent refusal and a network error to temporary', async () => {
    const refused = Object.assign(new Error('fetch refused'), { _tag: 'fetch_refused' });
    expect(await call(refused)).toMatchObject({
      ok: false,
      error: { code: 'error_google_logging_fetch_refused', progress: 'not_sent' },
    });
    expect(await call(new TypeError('network down'))).toMatchObject({
      ok: false,
      error: {
        code: 'error_google_logging_unavailable',
        retry: 'temporary',
        progress: 'sent_without_answer',
      },
    });
  });

  test('maps a 200 that is not JSON to a bad answer', async () => {
    expect(await call(new Response('nope', { status: 200 }))).toMatchObject({
      ok: false,
      error: { code: 'error_google_logging_bad_answer' },
    });
  });
});
