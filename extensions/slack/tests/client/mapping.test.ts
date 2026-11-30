import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { slack } from '../../src/client/api';
import { answer, fixture, replay } from '../fixtures/replay';

const token = 'xoxb-test-token-never-logged';

/**
 * Sends one Slack call answered by the given response.
 * @param response The answer.
 * @param write True to send a write (chat.postMessage), false for a read.
 * @returns The result.
 */
async function call(response: Response, write = false) {
  const fake = replay([response]);
  return slack(
    {
      fetch: fake.fetch,
      token: new Secret(token),
      method: write ? 'chat.postMessage' : 'conversations.history',
      ...(write
        ? { body: { channel: 'C0123456789', text: 'hi' } }
        : { query: { channel: 'C0123456789' } }),
      target: 'C0123456789',
    },
    new AbortController().signal,
  );
}

describe('slackFailure', () => {
  test.each([
    ['errors/auth', 'error_slack_unauthenticated', 'unauthenticated', 'invalid_auth'],
    ['errors/member', 'error_slack_denied', 'denied', 'not_in_channel'],
    ['errors/scope', 'error_slack_denied', 'denied', 'missing_scope'],
    ['errors/channel', 'error_slack_not_found', 'not_found', 'channel_not_found'],
    ['errors/long', 'error_slack_invalid', 'invalid', 'msg_too_long'],
  ])(
    'maps the captured %s answer to a permanent refusal %s',
    async (name, code, kind, vendorCode) => {
      expect(await call(await fixture(name), true)).toMatchObject({
        ok: false,
        error: {
          code,
          kind,
          vendorCode,
          retry: 'permanent',
          progress: 'refused',
          provider: 'slack',
          operation: 'chat.postMessage',
          target: 'C0123456789',
        },
      });
    },
  );

  test.each(['not_authed', 'account_inactive', 'token_revoked', 'token_expired'])(
    'maps %s to unauthenticated',
    async (error) => {
      expect(await call(answer(200, { ok: false, error }))).toMatchObject({
        ok: false,
        error: { code: 'error_slack_unauthenticated', retry: 'permanent', vendorCode: error },
      });
    },
  );

  test.each([
    ['is_archived', 'error_slack_denied'],
    ['restricted_action', 'error_slack_denied'],
    ['not_allowed_token_type', 'error_slack_denied'],
    ['thread_not_found', 'error_slack_not_found'],
    ['invalid_metadata_format', 'error_slack_invalid'],
    ['invalid_arguments', 'error_slack_invalid'],
    ['invalid_cursor', 'error_slack_invalid'],
    ['no_text', 'error_slack_invalid'],
  ])('maps %s to a permanent %s', async (error, code) => {
    expect(await call(answer(200, { ok: false, error }), true)).toMatchObject({
      ok: false,
      error: { code, retry: 'permanent', progress: 'refused', vendorCode: error },
    });
  });

  test('maps a 429 to a temporary rate limit until Retry-After, for a read and a write alike', async () => {
    const before = Date.now();
    const read = await call(await fixture('errors/ratelimited'));
    const write = await call(await fixture('errors/ratelimited'), true);
    expect([read, write]).toMatchObject([
      {
        ok: false,
        error: {
          code: 'error_slack_rate_limited',
          kind: 'rate_limited',
          retry: 'temporary',
          progress: 'refused',
          vendorCode: 'ratelimited',
        },
      },
      {
        ok: false,
        error: { code: 'error_slack_rate_limited', retry: 'temporary', progress: 'refused' },
      },
    ]);
    if (read.ok) throw new Error('expected a failure');
    const reset = Date.parse(/until (\S+)\./.exec(read.error.message)?.[1] ?? '');
    expect(reset - before).toBeGreaterThanOrEqual(30_000);
    expect(reset - before).toBeLessThan(31_000);
    expect(read.error.retryAt?.getTime()).toBe(reset);
  });

  test('maps the rate_limited of a message posted too fast to a temporary refusal', async () => {
    expect(await call(answer(200, { ok: false, error: 'rate_limited' }), true)).toMatchObject({
      ok: false,
      error: { code: 'error_slack_rate_limited', retry: 'temporary', progress: 'refused' },
    });
  });

  test('keeps a 5xx temporary for a read and permanent, maybe sent, for a write', async () => {
    const read = await call(answer(503, null));
    const write = await call(answer(503, null), true);
    expect([read, write]).toMatchObject([
      {
        ok: false,
        error: { code: 'error_slack_unavailable', retry: 'temporary', vendorCode: '503' },
      },
      {
        ok: false,
        error: {
          code: 'error_slack_unavailable',
          retry: 'permanent',
          progress: 'sent_without_answer',
        },
      },
    ]);
  });

  test('maps the captured internal_error to maybe sent: temporary for a read, permanent for a write', async () => {
    const read = await call(await fixture('errors/internal'));
    const write = await call(await fixture('errors/internal'), true);
    expect([read, write]).toMatchObject([
      {
        ok: false,
        error: {
          code: 'error_slack_unavailable',
          retry: 'temporary',
          progress: 'sent_without_answer',
        },
      },
      {
        ok: false,
        error: {
          code: 'error_slack_unavailable',
          retry: 'permanent',
          progress: 'sent_without_answer',
        },
      },
    ]);
  });

  test('maps a redirect to a permanent refusal', async () => {
    expect(await call(answer(302, null, { location: 'https://example.com/' }))).toMatchObject({
      ok: false,
      error: {
        code: 'error_slack_redirected',
        kind: 'rejected',
        retry: 'permanent',
        vendorCode: '302',
      },
    });
  });

  test('maps an unknown error string to the named unexpected fallback, keeping the raw code', async () => {
    const result = await call(await fixture('errors/unknown'));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_slack_unexpected',
        kind: 'internal',
        retry: 'permanent',
        progress: 'bad_answer',
        vendorCode: 'brand_new_failure',
      },
    });
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.message).toContain('brand_new_failure');
  });

  test('maps an unclassified HTTP status with no Slack body to unexpected', async () => {
    expect(await call(answer(418, null))).toMatchObject({
      ok: false,
      error: { code: 'error_slack_unexpected', retry: 'permanent', vendorCode: '418' },
    });
  });

  test('keeps the status and Slack body in the cause and never the token', async () => {
    const result = await call(await fixture('errors/scope'), true);
    expect(result).toMatchObject({
      ok: false,
      error: {
        cause: { status: 200, body: { ok: false, error: 'missing_scope', needed: 'chat:write' } },
      },
    });
    expect(JSON.stringify(result)).not.toContain(token);
  });
});
