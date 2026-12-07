import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createConnectionsAllow } from '../../src/handlers/grants';
import { createOauth } from '../../src/http/oauth';
import { createLimiter } from '../../src/http/rate';
import { contextOf, memoryGrantStore } from '../handlers/seed';

const publicAddress = 'https://edgar.example.com';
const web = 'https://console.example.com';
const redirect = 'http://127.0.0.1:4000/callback';
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

const Tokens = z.object({
  access_token: z.string().regex(/^edgar_pat_[A-Za-z0-9_-]{43}$/),
  token_type: z.literal('Bearer'),
  expires_in: z.literal(3600),
  refresh_token: z.string().regex(/^edgar_pat_[A-Za-z0-9_-]{43}$/),
  scope: z.enum(['read', 'write']),
});

/**
 * Builds the OAuth endpoints and the allow handler over one memory store and one clock.
 * @param limit How many requests an address may make a minute on each endpoint.
 * @returns The endpoint, the allow handler, the store's connections and the clock to move.
 */
function setup(limit = 100) {
  const clock = { now: 1_800_000_000_000 };
  const now = () => clock.now;
  const { store, connections } = memoryGrantStore();
  const oauth = createOauth({
    publicAddress,
    web,
    store,
    limits: {
      register: createLimiter({ limit, windowMs: 60_000 }),
      token: createLimiter({ limit, windowMs: 60_000 }),
    },
    log: { log: () => undefined },
    maxBodyBytes: 4096,
    now,
  });
  const allow = createConnectionsAllow({ store, issuer: publicAddress, now });
  return { oauth, allow, connections, clock };
}

type Setup = ReturnType<typeof setup>;

/**
 * Sends one request to the endpoints.
 * @param oauth The endpoints.
 * @param path The path.
 * @param init The method, headers and body.
 * @returns The status and the parsed body.
 */
async function send(oauth: Setup['oauth'], path: string, init?: RequestInit) {
  const response = await oauth(new Request(`${publicAddress}${path}`, init), '127.0.0.1');
  return {
    status: response.status,
    body: z.record(z.string(), z.unknown()).parse(await response.json()),
  };
}

/**
 * Registers a client.
 * @param oauth The endpoints.
 * @param metadata The registration body.
 * @returns The status and the parsed body.
 */
async function register(oauth: Setup['oauth'], metadata: unknown) {
  return send(oauth, '/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(metadata),
  });
}

/**
 * Posts a form to the token endpoint.
 * @param oauth The endpoints.
 * @param fields The form's fields.
 * @returns The status and the parsed body.
 */
async function token(oauth: Setup['oauth'], fields: Record<string, string>) {
  return send(oauth, '/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}

/**
 * Posts a form to the revocation endpoint.
 * @param oauth The endpoints.
 * @param fields The form's fields.
 * @returns The status and the parsed body.
 */
async function revoke(oauth: Setup['oauth'], fields: Record<string, string>) {
  return send(oauth, '/oauth/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}

/**
 * Registers a client and has an operator allow it, as the consent page does.
 * @param context The endpoints and the allow handler.
 * @returns The client's id and the code the app gets back.
 */
async function allowed(context: Setup) {
  const registered = await register(context.oauth, {
    redirect_uris: [redirect],
    client_name: 'Desk app',
  });
  const clientId = z.string().parse(registered.body['client_id']);
  const operator = await contextOf('ada@example.com', { default_role: 'operator' });
  const result = await context.allow(
    {
      clientId,
      redirectUri: redirect,
      responseType: 'code',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: 'st-1',
      access: 'write',
    },
    operator,
  );
  if (!result.ok) throw new Error(result.error.code);
  const code = new URL(result.value.redirect).searchParams.get('code') ?? '';
  return { clientId, code };
}

/**
 * Builds the form that exchanges a code.
 * @param clientId The client.
 * @param code The code.
 * @returns The fields.
 */
function exchangeOf(clientId: string, code: string): Record<string, string> {
  return {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    client_id: clientId,
    code_verifier: verifier,
  };
}

describe('the OAuth metadata', () => {
  test('names /mcp, this server as its authorization server, the console sign-in, and S256 public clients only', async () => {
    const { oauth } = setup();
    const resource = await send(oauth, '/.well-known/oauth-protected-resource');
    const suffixed = await send(oauth, '/.well-known/oauth-protected-resource/mcp');
    const server = await send(oauth, '/.well-known/oauth-authorization-server');
    const missing = await oauth(new Request(`${publicAddress}/.well-known/other`), '127.0.0.1');
    expect([resource.body, suffixed.body, missing.status]).toEqual([
      {
        resource: `${publicAddress}/mcp`,
        authorization_servers: [publicAddress],
        bearer_methods_supported: ['header'],
        scopes_supported: ['read', 'write'],
        resource_name: 'EDGAR',
      },
      resource.body,
      404,
    ]);
    expect(server.body).toMatchObject({
      issuer: publicAddress,
      authorization_endpoint: `${web}/authorize`,
      token_endpoint: `${publicAddress}/oauth/token`,
      registration_endpoint: `${publicAddress}/oauth/register`,
      revocation_endpoint: `${publicAddress}/oauth/revoke`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
    });
  });
});

describe('client registration', () => {
  test('registers a public client, its name cut to 60 characters with no control characters', async () => {
    const { oauth } = setup();
    const answered = await register(oauth, {
      redirect_uris: ['acme-desk://callback.acme/oauth/callback', redirect],
      client_name: `\u0007${'n'.repeat(70)}`,
      token_endpoint_auth_method: 'client_secret_post',
    });
    expect(answered).toMatchObject({
      status: 201,
      body: {
        client_name: 'n'.repeat(60),
        redirect_uris: ['acme-desk://callback.acme/oauth/callback', redirect],
        token_endpoint_auth_method: 'none',
        client_id_issued_at: 1_800_000_000,
      },
    });
  });

  test('refuses a return address off loopback over http, no return address, and a body that is not JSON', async () => {
    const { oauth } = setup();
    const offLoopback = await register(oauth, { redirect_uris: ['http://example.com/callback'] });
    const script = await register(oauth, { redirect_uris: ['javascript:alert(1)'] });
    const none = await register(oauth, { client_name: 'x' });
    const form = await send(oauth, '/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'redirect_uris=https://example.com',
    });
    expect([offLoopback, script, none, form].map((answer) => answer.body['error'])).toEqual([
      'invalid_redirect_uri',
      'invalid_redirect_uri',
      'invalid_client_metadata',
      'invalid_client_metadata',
    ]);
  });

  test('refuses past its limit per address', async () => {
    const { oauth } = setup(1);
    await register(oauth, { redirect_uris: [redirect] });
    const second = await register(oauth, { redirect_uris: [redirect] });
    expect(second.status).toBe(429);
  });
});

describe('the code exchange', () => {
  test('answers a connection’s tokens for the verifier of the code’s S256 challenge, and stores only their hashes', async () => {
    const context = setup();
    const { clientId, code } = await allowed(context);
    const answered = await token(context.oauth, exchangeOf(clientId, code));
    const tokens = Tokens.parse(answered.body);
    const refreshed = await token(context.oauth, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    });
    const [held] = context.connections;
    expect([
      answered.status,
      tokens.scope,
      context.connections.length,
      held?.memberId,
      held?.clientId,
      held?.access,
      [held?.accessHash, held?.refreshHash].map((hash) => /^[0-9a-f]{64}$/.test(hash ?? '')),
      [held?.accessHash, held?.refreshHash].includes(tokens.access_token),
      [held?.accessHash, held?.refreshHash].includes(tokens.refresh_token),
      refreshed.status,
    ]).toEqual([
      200,
      'write',
      1,
      '0195f0a0-0000-7000-8000-000000000001',
      clientId,
      'write',
      [true, true],
      false,
      false,
      200,
    ]);
  });

  test('refuses a wrong verifier, and the code is spent by that try', async () => {
    const context = setup();
    const { clientId, code } = await allowed(context);
    const wrong = await token(context.oauth, {
      ...exchangeOf(clientId, code),
      code_verifier: 'x'.repeat(43),
    });
    const right = await token(context.oauth, exchangeOf(clientId, code));
    expect([wrong.body['error'], right.body['error'], context.connections]).toEqual([
      'invalid_grant',
      'invalid_grant',
      [],
    ]);
  });

  test('refuses a code exchanged a second time', async () => {
    const context = setup();
    const { clientId, code } = await allowed(context);
    const first = await token(context.oauth, exchangeOf(clientId, code));
    const again = await token(context.oauth, exchangeOf(clientId, code));
    expect([first.status, again.status, again.body['error']]).toEqual([200, 400, 'invalid_grant']);
  });

  test('refuses a code past its two minutes', async () => {
    const context = setup();
    const { clientId, code } = await allowed(context);
    context.clock.now += 120_001;
    const late = await token(context.oauth, exchangeOf(clientId, code));
    expect(late.body['error']).toBe('invalid_grant');
  });

  test('refuses another return address or another client than the code was given to', async () => {
    const context = setup();
    const first = await allowed(context);
    const second = await allowed(context);
    const elsewhere = await token(context.oauth, {
      ...exchangeOf(first.clientId, first.code),
      redirect_uri: 'http://127.0.0.1:4000/other',
    });
    const otherClient = await token(context.oauth, exchangeOf(first.clientId, second.code));
    expect([elsewhere.body['error'], otherClient.body['error']]).toEqual([
      'invalid_grant',
      'invalid_grant',
    ]);
  });

  test('refuses an unknown grant type and a body that is not a form', async () => {
    const { oauth } = setup();
    const grant = await token(oauth, { grant_type: 'password' });
    const json = await send(oauth, '/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const repeated = await send(oauth, '/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&grant_type=refresh_token',
    });
    expect([grant.body['error'], json.body['error'], repeated.body['error']]).toEqual([
      'unsupported_grant_type',
      'invalid_request',
      'invalid_request',
    ]);
  });
});

describe('the refresh', () => {
  test('rotates both tokens, and refuses the old refresh token after', async () => {
    const context = setup();
    const { clientId, code } = await allowed(context);
    const first = Tokens.parse((await token(context.oauth, exchangeOf(clientId, code))).body);
    const refreshed = await token(context.oauth, {
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: clientId,
    });
    const second = Tokens.parse(refreshed.body);
    const replayed = await token(context.oauth, {
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: clientId,
    });
    const again = await token(context.oauth, {
      grant_type: 'refresh_token',
      refresh_token: second.refresh_token,
      client_id: clientId,
    });
    expect([
      second.access_token === first.access_token,
      second.refresh_token === first.refresh_token,
      context.connections.length,
      replayed.body['error'],
      again.status,
    ]).toEqual([false, false, 1, 'invalid_grant', 200]);
  });

  test('refuses the refresh token of a revoked connection, or sent by another client', async () => {
    const context = setup();
    const { clientId, code } = await allowed(context);
    const first = Tokens.parse((await token(context.oauth, exchangeOf(clientId, code))).body);
    const otherClient = await token(context.oauth, {
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: '0195f0a0-0000-7000-8000-0000000000ff',
    });
    for (const held of context.connections) held.revoked = true;
    const revoked = await token(context.oauth, {
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: clientId,
    });
    expect([otherClient.body['error'], revoked.body['error']]).toEqual([
      'invalid_grant',
      'invalid_grant',
    ]);
  });
});

describe('the revocation', () => {
  test('revokes a refresh token, so it no longer refreshes, and only for the client that holds it', async () => {
    const context = setup();
    const { clientId, code } = await allowed(context);
    const first = Tokens.parse((await token(context.oauth, exchangeOf(clientId, code))).body);
    const otherClient = await revoke(context.oauth, {
      token: first.refresh_token,
      client_id: '0195f0a0-0000-7000-8000-0000000000ff',
    });
    const stillLive = context.connections.map((held) => held.revoked);
    const revoked = await revoke(context.oauth, {
      token: first.refresh_token,
      token_type_hint: 'refresh_token',
      client_id: clientId,
    });
    const refreshed = await token(context.oauth, {
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: clientId,
    });
    expect([otherClient, stillLive, revoked, refreshed.body['error']]).toEqual([
      { status: 200, body: {} },
      [false],
      { status: 200, body: {} },
      'invalid_grant',
    ]);
  });

  test('answers 200 with an empty body for an unknown token, and refuses a request with no token', async () => {
    const context = setup();
    const { clientId } = await allowed(context);
    const unknown = await revoke(context.oauth, {
      token: 'edgar_pat_unknown',
      client_id: clientId,
    });
    const missing = await revoke(context.oauth, { client_id: clientId });
    expect([unknown, missing.status, missing.body['error']]).toEqual([
      { status: 200, body: {} },
      400,
      'invalid_request',
    ]);
  });
});
