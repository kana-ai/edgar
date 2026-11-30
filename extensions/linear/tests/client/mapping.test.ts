import { Secret } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import { graphql } from '../../src/client/graphql';
import { linearFailure } from '../../src/client/mapping';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'lin_api_test_key_never_logged';

/**
 * Sends one call answered by the given response.
 * @param response The answer.
 * @param read Whether the call only reads.
 * @returns The result.
 */
async function call(response: Response, read = true) {
  const fake = replay([response]);
  return graphql(
    {
      operation: 'issues.list',
      target: undefined,
      read,
      fetch: fake.fetch,
      token: new Secret(token),
      query: '{ viewer { id } }',
      variables: {},
    },
    new AbortController().signal,
  );
}

describe('linearFailure', () => {
  test.each([
    [
      'errors/unauthenticated',
      'error_linear_unauthenticated',
      'AUTHENTICATION_ERROR',
      'unauthenticated',
    ],
    ['errors/invalid', 'error_linear_invalid', 'GRAPHQL_VALIDATION_FAILED', 'invalid'],
    ['errors/syntax', 'error_linear_invalid', 'GRAPHQL_PARSE_FAILED', 'invalid'],
    ['errors/missing', 'error_linear_invalid', 'INPUT_ERROR', 'invalid'],
  ])('maps the captured %s answer to a permanent %s', async (name, code, vendorCode, kind) => {
    const result = await call(await fixture(name));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code,
        kind,
        vendorCode,
        retry: 'permanent',
        progress: 'refused',
        provider: 'linear',
        operation: 'issues.list',
      },
    });
  });

  test('treats a 200 with an errors array as a failure, keeping the status in the cause', async () => {
    const result = await call(await fixture('errors/missing'));
    expect(result).toMatchObject({ ok: false, error: { cause: { status: 200 } } });
  });

  test.each([true, false])(
    'maps RATELIMITED to a temporary rate limit for a read of %p, since Linear refused it',
    async (read) => {
      const result = await call(await fixture('errors/limited'), read);
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'error_linear_rate_limited',
          kind: 'rate_limited',
          retry: 'temporary',
          vendorCode: 'RATELIMITED',
        },
      });
    },
  );

  test('keeps a server error temporary for a read and permanent for a write', async () => {
    const read = await call(answer(503, { errors: [] }), true);
    const write = await call(answer(503, { errors: [] }), false);
    expect([read, write]).toMatchObject([
      {
        ok: false,
        error: { code: 'error_linear_unavailable', retry: 'temporary', progress: 'bad_answer' },
      },
      {
        ok: false,
        error: { code: 'error_linear_unavailable', retry: 'permanent', progress: 'bad_answer' },
      },
    ]);
  });

  test.each([
    ['a near-miss code', 200, 'RATE_LIMITED'],
    ['a lower-case code', 200, 'ratelimited'],
    ['a prototype key as code', 200, 'constructor'],
    ['an unclassified status', 418, undefined],
  ])('maps %s to unexpected and permanent', async (_case, status, code) => {
    const body = { errors: [{ message: 'x', extensions: code === undefined ? {} : { code } }] };
    const result = await call(answer(status, body));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_linear_unexpected',
        kind: 'internal',
        retry: 'permanent',
        progress: 'bad_answer',
        vendorCode: code,
      },
    });
  });

  test('reads the reset from Retry-After before the reset header', () => {
    const headers = new Headers({
      'retry-after': 'soon',
      'x-ratelimit-requests-reset': '1795840840448',
    });
    const error = linearFailure(
      { operation: 'issues.list', target: undefined, read: true },
      { status: 429, headers, errors: [] },
    );
    expect(error).toMatchObject({ code: 'error_linear_rate_limited', retry: 'temporary' });
    expect(error.message).toContain(new Date(1795840840448).toISOString());
    expect(error.retryAt?.getTime()).toBe(1795840840448);
  });

  test('never puts the API key in the error', async () => {
    const result = await call(await fixture('errors/unauthenticated'));
    expect(JSON.stringify(result)).not.toContain(token);
  });
});
