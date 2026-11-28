import { describe, expect, test } from 'bun:test';
import {
  expiresSoon,
  loginSecrets,
  loginText,
  parseLogin,
  renewLogin,
  type ChatgptLogin,
} from '../../src/credentials/login';

const now = Date.parse('2026-11-28T10:00:00Z');

/**
 * Builds an unsigned JWT with the given claims.
 * @param claims The payload.
 * @returns The token.
 */
function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.sig`;
}

const idToken = jwt({
  'https://api.openai.com/auth': { chatgpt_account_id: 'account-from-claim' },
});
const accessToken = jwt({ exp: now / 1000 + 3600 });

/** A Codex auth.json as `codex login` writes it, with an API key the import must drop. */
const authFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: 'sentinel-file-api-key',
  tokens: {
    id_token: idToken,
    access_token: accessToken,
    refresh_token: 'sentinel-refresh-1',
    account_id: 'account-1',
    login_owner_id: 'owner-1',
    oauth_provenance: { issuer: 'https://auth.openai.com', client_id: 'client-1' },
  },
  last_refresh: '2026-11-20T10:00:00Z',
};

/**
 * Reads a login a test needs to be valid.
 * @param value The auth.json content.
 * @returns The login.
 */
function loginOf(value: unknown): ChatgptLogin {
  const parsed = parseLogin(JSON.stringify(value));
  if (!parsed.ok) throw new Error(parsed.error.code);
  return parsed.value;
}

/**
 * Builds a fake token endpoint that answers one status and body, and records each request.
 * @param status The status.
 * @param body The body.
 * @returns The fetch and the requests it saw.
 */
function endpoint(status: number, body: unknown) {
  const calls: { readonly url: string; readonly body: unknown }[] = [];
  return {
    calls,
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(typeof init.body === 'string' ? init.body : '') });
      return new Response(JSON.stringify(body), { status });
    },
  };
}

describe('parseLogin', () => {
  test('reads a Codex auth.json, and the stored form keeps no API key and no other field', () => {
    const login = loginOf(authFile);
    expect(login).toEqual({
      idToken,
      accessToken,
      refreshToken: 'sentinel-refresh-1',
      accountId: 'account-1',
      clientId: 'client-1',
      renewedAt: '2026-11-20T10:00:00Z',
    });
    const text = loginText(login);
    expect(text).not.toContain('sentinel-file-api-key');
    expect(text).not.toContain('owner-1');
    expect(parseLogin(text)).toEqual({ ok: true, value: login });
  });

  test('reads an older file with no mode, no account id and no provenance, taking the account from the ID token', () => {
    const { auth_mode: _mode, ...older } = authFile;
    const login = loginOf({
      ...older,
      tokens: { id_token: idToken, access_token: accessToken, refresh_token: 'sentinel-refresh-1' },
    });
    expect([login.accountId, login.clientId]).toEqual(['account-from-claim', undefined]);
  });

  test('refuses a file that is not JSON, not a ChatGPT login, or misses a field', () => {
    const { refresh_token: _refresh, ...noRefresh } = authFile.tokens;
    const cases = [
      'not json',
      JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sentinel-file-api-key' }),
      JSON.stringify({ ...authFile, auth_mode: 'apikey' }),
      JSON.stringify({ ...authFile, tokens: noRefresh }),
      JSON.stringify({ ...authFile, tokens: { ...authFile.tokens, id_token: 'not-a-jwt' } }),
      JSON.stringify({
        ...authFile,
        tokens: { ...authFile.tokens, account_id: null, id_token: jwt({}) },
      }),
    ];
    for (const text of cases)
      expect(parseLogin(text)).toMatchObject({
        ok: false,
        error: { code: 'error_credential_login_invalid' },
      });
  });

  test('never names a token in its refusal', () => {
    const result = parseLogin(
      JSON.stringify({ ...authFile, tokens: { ...authFile.tokens, id_token: 'sentinel-id' } }),
    );
    expect(JSON.stringify(result)).not.toContain('sentinel-id');
  });
});

describe('expiresSoon', () => {
  test('is true within five minutes of the access token expiry, and false with no readable expiry', () => {
    const login = loginOf(authFile);
    const soon = { ...login, accessToken: jwt({ exp: now / 1000 + 299 }) };
    const later = { ...login, accessToken: jwt({ exp: now / 1000 + 301 }) };
    const opaque = { ...login, accessToken: 'opaque-token' };
    expect([soon, later, opaque].map((entry) => expiresSoon(entry, now))).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe('loginSecrets', () => {
  test('lists every token of the login', () => {
    expect(loginSecrets(loginOf(authFile))).toEqual([idToken, accessToken, 'sentinel-refresh-1']);
  });
});

describe('renewLogin', () => {
  test('sends the refresh token with the login client and keeps the rotated pair', async () => {
    const fake = endpoint(200, {
      access_token: 'sentinel-access-2',
      refresh_token: 'sentinel-refresh-2',
      id_token: 'id-2',
    });
    const renewed = await renewLogin(fake.fetch, loginOf(authFile), now);
    expect(fake.calls).toEqual([
      {
        url: 'https://auth.openai.com/oauth/token',
        body: {
          client_id: 'client-1',
          grant_type: 'refresh_token',
          refresh_token: 'sentinel-refresh-1',
        },
      },
    ]);
    expect(renewed).toMatchObject({
      ok: true,
      value: {
        accessToken: 'sentinel-access-2',
        refreshToken: 'sentinel-refresh-2',
        idToken: 'id-2',
        accountId: 'account-1',
        renewedAt: '2026-11-28T10:00:00.000Z',
      },
    });
  });

  test('keeps the refresh token and ID token when the answer rotates neither, with the Codex client by default', async () => {
    const fake = endpoint(200, { access_token: 'sentinel-access-2' });
    const login = { ...loginOf(authFile), clientId: undefined };
    const renewed = await renewLogin(fake.fetch, login, now);
    expect(fake.calls[0]?.body).toMatchObject({ client_id: 'app_EMoamEEZ73f0CkXaXp7hrann' });
    expect(renewed).toMatchObject({
      ok: true,
      value: { refreshToken: 'sentinel-refresh-1', idToken },
    });
  });

  test('maps a refused refresh, a busy endpoint, a bad answer and no answer to their codes', async () => {
    const login = loginOf(authFile);
    const results = await Promise.all([
      renewLogin(endpoint(400, { error: 'invalid_grant' }).fetch, login, now),
      renewLogin(endpoint(401, {}).fetch, login, now),
      renewLogin(endpoint(429, {}).fetch, login, now),
      renewLogin(endpoint(503, {}).fetch, login, now),
      renewLogin(endpoint(302, {}).fetch, login, now),
      renewLogin(endpoint(200, { refresh_token: 'sentinel-refresh-2' }).fetch, login, now),
      renewLogin(() => Promise.reject(new TypeError('fetch failed')), login, now),
    ]);
    expect(results.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_credential_refused',
      'error_credential_refused',
      'error_credential_check_failed',
      'error_credential_check_failed',
      'error_credential_check_failed',
      'error_credential_check_failed',
      'error_upstream_unreachable',
    ]);
  });
});
