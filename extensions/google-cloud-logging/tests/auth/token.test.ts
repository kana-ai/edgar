import { describe, expect, test } from 'bun:test';
import { Secret } from '@edgar/core';
import { loggingScope, tokenEndpoint, tokenSource } from '../../src/auth/token';
import { fixture, replay, serviceAccount } from '../fixtures/replay';

const signal = new AbortController().signal;
const start = Date.parse('2026-11-28T05:00:00Z');

/**
 * Decodes one base64url part of a JWT as JSON.
 * @param part The part.
 * @returns The JSON.
 */
function decoded(part: string): unknown {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * Decodes the claims of the assertion in a sent token request.
 * @param body The form body that was sent.
 * @returns The claims, as JSON.
 */
function sentClaims(body: string | undefined): unknown {
  const assertion = new URLSearchParams(body ?? '').get('assertion') ?? '';
  return decoded(assertion.split('.')[1] ?? '');
}

describe('tokenSource', () => {
  test('signs an RS256 assertion for the logging read scope and exchanges it', async () => {
    const account = await serviceAccount();
    const fake = replay([await fixture('token/granted')]);
    const token = await tokenSource(new Secret(account.json), fake.fetch, () => start).token(
      signal,
    );
    expect(token.ok && token.value.reveal()).toBe('ya29.test-token-never-logged');
    const [sent] = fake.sent;
    expect(sent?.url).toBe(tokenEndpoint);
    const form = new URLSearchParams(sent?.body ?? '');
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [header = '', claims = '', signature = ''] = (form.get('assertion') ?? '').split('.');
    expect(decoded(header)).toEqual({
      alg: 'RS256',
      typ: 'JWT',
      kid: 'b1e3f5a7c9d1e3f5a7c9d1e3f5a7c9d1e3f5a7c9',
    });
    expect(decoded(claims)).toEqual({
      iss: 'edgar-logs@shop-prod-381.iam.gserviceaccount.com',
      scope: loggingScope,
      aud: tokenEndpoint,
      iat: start / 1000,
      exp: start / 1000 + 3600,
    });
    const verified = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      account.publicKey,
      Buffer.from(signature, 'base64url'),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(verified).toBe(true);
  });

  test('reuses the token until a minute before it expires, then exchanges a new one', async () => {
    const account = await serviceAccount();
    const fake = replay([await fixture('token/granted'), await fixture('token/granted')]);
    const clock = { now: start };
    const tokens = tokenSource(new Secret(account.json), fake.fetch, () => clock.now);
    await tokens.token(signal);
    clock.now = start + 3599_000 - 61_000;
    await tokens.token(signal);
    expect(fake.sent).toHaveLength(1);
    clock.now = start + 3599_000 - 59_000;
    await tokens.token(signal);
    expect(fake.sent).toHaveLength(2);
  });

  test.each([
    ['text that is not JSON', 'not json'],
    ['a key of another type', JSON.stringify({ type: 'authorized_user' })],
    [
      'a private key that is not PEM',
      JSON.stringify({
        type: 'service_account',
        client_email: 'a@b.co',
        private_key: 'x'.repeat(200),
      }),
    ],
  ])('refuses %s without calling Google', async (_case, json) => {
    const fake = replay([]);
    const token = await tokenSource(new Secret(json), fake.fetch, () => start).token(signal);
    expect(token).toMatchObject({
      ok: false,
      error: {
        code: 'error_google_logging_credentials_invalid',
        progress: 'not_sent',
        retry: 'permanent',
      },
    });
    expect(fake.sent).toHaveLength(0);
  });

  test('maps a refused grant and never puts the key or token in the error', async () => {
    const account = await serviceAccount();
    const fake = replay([await fixture('token/refused')]);
    const token = await tokenSource(new Secret(account.json), fake.fetch, () => start).token(
      signal,
    );
    expect(token).toMatchObject({
      ok: false,
      error: { code: 'error_google_logging_unauthenticated', vendorCode: 'invalid_grant' },
    });
    expect(JSON.stringify(token)).not.toContain('PRIVATE KEY');
    expect(JSON.stringify(token)).not.toContain(
      new URLSearchParams(fake.sent[0]?.body ?? '').get('assertion') ?? 'none',
    );
  });

  test('assertion_carries_the_requested_scope', async () => {
    const account = await serviceAccount();
    const fake = replay([await fixture('token/granted')]);
    const scope = 'https://www.googleapis.com/auth/devstorage.read_only';
    await tokenSource(new Secret(account.json), fake.fetch, () => start, scope).token(signal);
    expect(sentClaims(fake.sent[0]?.body)).toMatchObject({ scope });
  });

  test('default_scope_is_logging_read', async () => {
    const account = await serviceAccount();
    const fake = replay([await fixture('token/granted')]);
    await tokenSource(new Secret(account.json), fake.fetch, () => start).token(signal);
    expect(sentClaims(fake.sent[0]?.body)).toMatchObject({
      scope: 'https://www.googleapis.com/auth/logging.read',
    });
  });

  test('maps a grant of the wrong shape to a bad answer', async () => {
    const account = await serviceAccount();
    const fake = replay([Response.json({ token_type: 'Bearer' })]);
    const token = await tokenSource(new Secret(account.json), fake.fetch, () => start).token(
      signal,
    );
    expect(token).toMatchObject({ ok: false, error: { code: 'error_google_logging_bad_answer' } });
  });
});
