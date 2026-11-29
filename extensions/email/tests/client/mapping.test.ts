import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { sendgrid } from '../../src/client/api';
import { answer, fixture, replay } from '../fixtures/replay';

const key = 'SG.test-key-never-logged';

/**
 * Sends one mail answered by the given response.
 * @param response The answer.
 * @returns The result.
 */
async function call(response: Response) {
  const fake = replay([response]);
  return sendgrid(
    { fetch: fake.fetch, key: new Secret(key), body: {}, target: 'team@example.com' },
    new AbortController().signal,
  );
}

describe('sendgridFailure', () => {
  test.each([
    ['errors/invalid', 'error_email_invalid', 'invalid', '400'],
    ['errors/key', 'error_email_unauthenticated', 'unauthenticated', '401'],
    ['errors/sender', 'error_email_denied', 'denied', '403'],
    ['errors/large', 'error_email_invalid', 'invalid', '413'],
  ])('maps the %s answer to a permanent refusal %s', async (name, code, kind, vendorCode) => {
    expect(await call(await fixture(name))).toMatchObject({
      ok: false,
      error: {
        code,
        kind,
        vendorCode,
        retry: 'permanent',
        progress: 'refused',
        provider: 'sendgrid',
        operation: 'mail.send',
        target: 'team@example.com',
      },
    });
  });

  test('maps a 429 to a temporary rate limit, refused', async () => {
    expect(await call(await fixture('errors/ratelimited'))).toMatchObject({
      ok: false,
      error: {
        code: 'error_email_rate_limited',
        kind: 'rate_limited',
        retry: 'temporary',
        progress: 'refused',
      },
    });
  });

  test.each([500, 503])('maps a %p to a temporary unavailable, maybe sent', async (status) => {
    expect(await call(answer(status, null))).toMatchObject({
      ok: false,
      error: {
        code: 'error_email_unavailable',
        retry: 'temporary',
        progress: 'sent_without_answer',
        vendorCode: String(status),
      },
    });
  });

  test('maps a redirect to a permanent refusal', async () => {
    expect(await call(answer(302, null, { location: 'https://example.com/' }))).toMatchObject({
      ok: false,
      error: { code: 'error_email_redirected', kind: 'rejected', retry: 'permanent' },
    });
  });

  test.each([200, 418])(
    'maps an unclassified %p to the named unexpected fallback',
    async (status) => {
      const result = await call(answer(status, null));
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'error_email_unexpected',
          kind: 'internal',
          retry: 'permanent',
          progress: 'bad_answer',
          vendorCode: String(status),
        },
      });
    },
  );

  test("keeps the status and SendGrid's errors in the cause and never the key", async () => {
    const result = await call(await fixture('errors/sender'));
    expect(result).toMatchObject({
      ok: false,
      error: { cause: { status: 403, body: { errors: [{ field: 'from' }] } } },
    });
    expect(JSON.stringify(result)).not.toContain(key);
  });
});
