import { describe, expect, test } from 'bun:test';
import { parseLogin, readLogin, toLogin } from '../../src/login/file';
import { accessToken, authFile, idToken, jwt, loginOf, now } from './sample';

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
    const text = toLogin(login).text;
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

describe('toLogin', () => {
  test('signs with the access token for the account, renews by spending the refresh token, and redacts every token', () => {
    const login = toLogin(loginOf(authFile));
    expect([login.accessToken, login.account, login.renewal, login.secrets]).toEqual([
      accessToken,
      'account-1',
      'sentinel-refresh-1',
      [idToken, accessToken, 'sentinel-refresh-1'],
    ]);
  });

  test('is renewed five minutes before its access token expires, and only after a 401 with no readable expiry', () => {
    const login = loginOf(authFile);
    const expiring = toLogin({ ...login, accessToken: jwt({ exp: now / 1000 + 600 }) });
    const opaque = toLogin({ ...login, accessToken: 'opaque-token' });
    expect([expiring.renewBy, opaque.renewBy]).toEqual([now + 300_000, undefined]);
  });
});

describe('readLogin', () => {
  test('reads a login file as a provider login, and refuses one it cannot read', () => {
    expect(readLogin(JSON.stringify(authFile))).toMatchObject({
      ok: true,
      value: { accessToken, account: 'account-1', renewal: 'sentinel-refresh-1' },
    });
    expect(readLogin('not json')).toMatchObject({
      ok: false,
      error: { code: 'error_credential_login_invalid' },
    });
  });
});
