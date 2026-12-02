import { describe, expect, test } from 'bun:test';
import { toLogin } from '../../src/login/file';
import { logins, renewLogin } from '../../src/login/renew';
import { authFile, idToken, loginOf, now } from './sample';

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

describe('logins', () => {
  test('renews a stored login and keeps the rotated pair in the text it is stored as', async () => {
    const fake = endpoint(200, {
      access_token: 'sentinel-access-2',
      refresh_token: 'sentinel-refresh-2',
    });
    const renewed = await logins.renew(fake.fetch, toLogin(loginOf(authFile)), now);
    expect(renewed).toMatchObject({
      ok: true,
      value: { accessToken: 'sentinel-access-2', renewal: 'sentinel-refresh-2' },
    });
    expect(renewed.ok ? logins.read(renewed.value.text) : renewed).toMatchObject({
      ok: true,
      value: { accessToken: 'sentinel-access-2', renewal: 'sentinel-refresh-2' },
    });
  });

  test('refuses to renew a login whose text is not a ChatGPT login, without calling the endpoint', async () => {
    const fake = endpoint(200, { access_token: 'sentinel-access-2' });
    const login = { ...toLogin(loginOf(authFile)), text: 'not json' };
    const renewed = await logins.renew(fake.fetch, login, now);
    expect([renewed.ok ? 'ok' : renewed.error.code, fake.calls.length]).toEqual([
      'error_credential_login_invalid',
      0,
    ]);
  });
});
