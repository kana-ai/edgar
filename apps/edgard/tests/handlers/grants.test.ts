import { localScope } from '@edgar/access';
import { describe, expect, test } from 'bun:test';
import { createConnectionsAllow, createConnectionsCheck } from '../../src/handlers/grants';
import { contextOf, memoryGrantStore } from './seed';

const issuer = 'https://edgar.example.com';

/**
 * Builds the two connection handlers over a memory store that knows one app.
 * @returns The handlers and the app's id.
 */
async function setup() {
  const { store } = memoryGrantStore();
  const registered = await store.register('Desk app', [
    'http://127.0.0.1:4000/callback',
    'acme-desk://callback.acme/oauth/callback',
  ]);
  if (!registered.ok) throw new Error(registered.error.code);
  const dependencies = { store, issuer, now: () => 0 };
  return {
    check: createConnectionsCheck(dependencies),
    allow: createConnectionsAllow(dependencies),
    clientId: registered.value,
  };
}

/**
 * Builds a request of the app.
 * @param clientId The app.
 * @param redirectUri Where it asks to return.
 * @returns The request as the consent page reads it.
 */
function requestOf(clientId: string, redirectUri: string) {
  return {
    clientId,
    redirectUri,
    responseType: 'code',
    codeChallenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    codeChallengeMethod: 'S256',
    state: 'st 1',
  } as const;
}

describe('the connection check', () => {
  test('names the app, where it returns you, and the address that tells it you said no with the state and issuer', async () => {
    const { check, clientId } = await setup();
    const viewer = await contextOf('bo@example.com', { default_role: 'viewer' });
    const result = await check(
      requestOf(clientId, 'acme-desk://callback.acme/oauth/callback'),
      viewer,
    );
    expect(result).toEqual({
      ok: true,
      value: {
        clientName: 'Desk app',
        returnsTo: 'acme-desk://callback.acme',
        denied:
          'acme-desk://callback.acme/oauth/callback?error=access_denied&state=st+1&iss=https%3A%2F%2Fedgar.example.com',
      },
    });
  });

  test('takes a registered loopback address on any port, and refuses an unknown app or an address it did not register', async () => {
    const { check, clientId } = await setup();
    const viewer = await contextOf('bo@example.com', { default_role: 'viewer' });
    const results = await Promise.all([
      check(requestOf(clientId, 'http://127.0.0.1:51234/callback'), viewer),
      check(requestOf(clientId, 'http://127.0.0.1:4000/other'), viewer),
      check(requestOf(clientId, 'https://example.com/callback'), viewer),
      check(
        requestOf('0195f0a0-0000-7000-8000-0000000000ff', 'http://127.0.0.1:4000/callback'),
        viewer,
      ),
    ]);
    expect(results.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'ok',
      'error_connection_redirect_mismatch',
      'error_connection_redirect_mismatch',
      'error_connection_client_unknown',
    ]);
  });
});

describe('allowing a connection', () => {
  test('returns the app a code with its state and the issuer', async () => {
    const { allow, clientId } = await setup();
    const viewer = await contextOf('bo@example.com', { default_role: 'viewer' });
    const result = await allow(
      { ...requestOf(clientId, 'http://127.0.0.1:4000/callback'), access: 'read' },
      viewer,
    );
    const back = new URL(result.ok ? result.value.redirect : 'http://refused.example.com');
    expect([
      back.origin + back.pathname,
      /^[A-Za-z0-9_-]{43}$/.test(back.searchParams.get('code') ?? ''),
      back.searchParams.get('state'),
      back.searchParams.get('iss'),
    ]).toEqual(['http://127.0.0.1:4000/callback', true, 'st 1', issuer]);
  });

  test('refuses a connection that acts to a Viewer everywhere, and the local principal', async () => {
    const { allow, clientId } = await setup();
    const viewer = await contextOf('bo@example.com', { default_role: 'viewer' });
    const local = { scope: localScope(), signal: new AbortController().signal };
    const asked = {
      ...requestOf(clientId, 'http://127.0.0.1:4000/callback'),
      access: 'write',
    } as const;
    const results = await Promise.all([allow(asked, viewer), allow(asked, local)]);
    expect(results.map((result) => (result.ok ? 'ok' : result.error.code))).toEqual([
      'error_token_write_denied',
      'error_token_member_only',
    ]);
  });
});
