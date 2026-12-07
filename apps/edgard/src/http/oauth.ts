import { RedirectUri } from '@edgar/contracts';
import { err, fromPromise, ok, type Problem, type Result } from '@edgar/core';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AllowedCode, GrantStore, Minted } from '../handlers/grants';
import { hashOf, mintToken } from '../handlers/tokens';
import type { Logger } from '../process/logger';
import { jsonOf } from './pipeline';
import type { Limiter } from './rate';

/** How long an access token works; the app then refreshes it. */
const accessLifetimeSeconds = 3600;

/** The paths of the protected resource metadata: the root one, and the one RFC 9728 names for `/mcp`. */
const resourcePaths = new Set([
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
]);

/** What the OAuth endpoints need: where edgard and the console are reached, the store, the limits of registering and of the token endpoint per client address, the log and the clock. */
export interface OauthOptions {
  readonly publicAddress: string;
  readonly web: string;
  readonly store: GrantStore;
  readonly limits: { readonly register: Limiter; readonly token: Limiter };
  readonly log: Logger;
  readonly maxBodyBytes: number;
  readonly now?: () => number;
}

const Registration = z.looseObject({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().max(1000).optional(),
});

const Exchange = z.object({
  code: z.string().max(200),
  redirect_uri: z.string().max(2000),
  client_id: z.uuid(),
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
});

const Refresh = z.object({ refresh_token: z.string().max(200), client_id: z.uuid() });

const Revocation = z.object({ token: z.string().max(200), client_id: z.uuid() });

/**
 * Names the protected resource metadata that `/mcp` points to when it refuses a request.
 * @param publicAddress Where edgard is reached.
 * @returns The metadata's address.
 */
export function resourceMetadataOf(publicAddress: string): string {
  return `${publicAddress}/.well-known/oauth-protected-resource`;
}

/**
 * Answers JSON that is never cached.
 * @param body The body.
 * @param status The status.
 * @param headers More headers.
 * @returns The response.
 */
function answer(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

/**
 * Refuses a request with an OAuth error code, and logs the refusal with its route and code.
 * @param options The endpoints' options.
 * @param route The endpoint.
 * @param error The OAuth error code.
 * @returns The 400 response.
 */
function refuse(options: OauthOptions, route: string, error: string): Response {
  options.log.log('info', 'refused', { route, code: error });
  return answer({ error }, 400);
}

/**
 * Answers a store failure with a bare 500, logged by its code and an error id.
 * @param options The endpoints' options.
 * @param route The endpoint.
 * @param failure The store's problem.
 * @returns The 500 response.
 */
function failed(options: OauthOptions, route: string, failure: Problem): Response {
  const errorId = crypto.randomUUID();
  options.log.log('error', failure.code, { route, errorId, kind: failure.kind });
  return answer({ error: 'server_error', error_description: `error id ${errorId}` }, 500);
}

/**
 * Counts one request of an address, and refuses it past the limit.
 * @param limiter The endpoint's limiter.
 * @param address The client address.
 * @returns The 429 response, or undefined to go on.
 */
function limited(limiter: Limiter, address: string): Response | undefined {
  const taken = limiter.take(address);
  if (taken.ok) return undefined;
  return answer({ error: 'temporarily_unavailable' }, 429, {
    'retry-after': String(taken.retryAfterSeconds),
  });
}

/**
 * Answers the protected resource metadata of `/mcp` (RFC 9728).
 * @param options The endpoints' options.
 * @returns The response.
 */
function resourceMetadata(options: OauthOptions): Response {
  return answer({
    resource: `${options.publicAddress}/mcp`,
    authorization_servers: [options.publicAddress],
    bearer_methods_supported: ['header'],
    scopes_supported: ['read', 'write'],
    resource_name: 'EDGAR',
  });
}

/**
 * Answers the authorization server metadata (RFC 8414): sign-in on the console, tokens, registration and revocation on edgard, S256 PKCE and public clients only.
 * @param options The endpoints' options.
 * @returns The response.
 */
function serverMetadata(options: OauthOptions): Response {
  const { publicAddress } = options;
  return answer({
    issuer: publicAddress,
    authorization_endpoint: `${options.web}/authorize`,
    token_endpoint: `${publicAddress}/oauth/token`,
    registration_endpoint: `${publicAddress}/oauth/register`,
    revocation_endpoint: `${publicAddress}/oauth/revoke`,
    revocation_endpoint_auth_methods_supported: ['none'],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read', 'write'],
    authorization_response_iss_parameter_supported: true,
  });
}

/**
 * Registers a public client (RFC 7591): its return addresses must be https, http on loopback or an app scheme; its name is cut to 60 characters with no control characters. Any other metadata it asks for is answered with what EDGAR does.
 * @param request The request.
 * @param address The client address.
 * @param options The endpoints' options.
 * @returns The 201 registration, or the refusal.
 */
async function register(
  request: Request,
  address: string,
  options: OauthOptions,
): Promise<Response> {
  const tooMany = limited(options.limits.register, address);
  if (tooMany !== undefined) return tooMany;
  const body = await jsonOf(request, options.maxBodyBytes);
  const parsed = Registration.safeParse(body.ok ? body.value : undefined);
  if (!parsed.success) return refuse(options, 'oauth.register', 'invalid_client_metadata');
  const uris = parsed.data.redirect_uris;
  if (!uris.every((uri) => RedirectUri.safeParse(uri).success)) {
    return refuse(options, 'oauth.register', 'invalid_redirect_uri');
  }
  const name =
    (parsed.data.client_name ?? '')
      .replace(/\p{Cc}/gu, '')
      .trim()
      .slice(0, 60) || 'MCP client';
  const id = await options.store.register(name, uris);
  if (!id.ok) return failed(options, 'oauth.register', id.error);
  const issuedAt = Math.floor((options.now ?? Date.now)() / 1000);
  return answer(
    {
      client_id: id.value,
      client_id_issued_at: issuedAt,
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    201,
  );
}

/**
 * Reads a form body: once per field, of at most the largest body.
 * @param request The request.
 * @param maxBodyBytes The largest body accepted.
 * @returns The fields, or undefined as the error when the body is not such a form.
 */
async function formOf(
  request: Request,
  maxBodyBytes: number,
): Promise<Result<Readonly<Record<string, string>>, undefined>> {
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/x-www-form-urlencoded(\s*;|$)/i.test(type)) return err(undefined);
  const text = await fromPromise(
    () => request.text(),
    () => undefined,
  );
  if (!text.ok || Buffer.byteLength(text.value) > maxBodyBytes) return err(undefined);
  const fields = new URLSearchParams(text.value);
  const names = [...fields.keys()];
  return new Set(names).size === names.length ? ok(Object.fromEntries(fields)) : err(undefined);
}

/**
 * Checks a PKCE verifier against the S256 challenge of its code, in constant time.
 * @param verifier The verifier the app sent.
 * @param challenge The challenge it sent when the member allowed it.
 * @returns True when they match.
 */
function verifies(verifier: string, challenge: string): boolean {
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/**
 * Tells whether a taken code may be exchanged: not expired, by the app it was given to, with the same return address and the verifier of its challenge.
 * @param code The code.
 * @param sent What the app sent.
 * @param at Now, in milliseconds.
 * @returns True when it may.
 */
function redeemable(code: AllowedCode, sent: z.output<typeof Exchange>, at: number): boolean {
  return (
    code.expiresAt.getTime() > at &&
    code.clientId === sent.client_id &&
    code.redirectUri === sent.redirect_uri &&
    verifies(sent.code_verifier, code.challenge)
  );
}

/**
 * Makes a new access and refresh token, has the store save their hashes, and answers them once.
 * @param options The endpoints' options.
 * @param save Saves the hashes and answers the connection's access, or undefined when it cannot.
 * @returns The token response, or the refusal.
 */
async function issue(
  options: OauthOptions,
  save: (minted: Minted) => Promise<Result<'read' | 'write' | undefined, Problem>>,
): Promise<Response> {
  const access = mintToken();
  const refresh = mintToken();
  const expiresAt = new Date((options.now ?? Date.now)() + accessLifetimeSeconds * 1000);
  const saved = await save({ accessHash: hashOf(access), refreshHash: hashOf(refresh), expiresAt });
  if (!saved.ok) return failed(options, 'oauth.token', saved.error);
  if (saved.value === undefined) return refuse(options, 'oauth.token', 'invalid_grant');
  return answer({
    access_token: access,
    token_type: 'Bearer',
    expires_in: accessLifetimeSeconds,
    refresh_token: refresh,
    scope: saved.value,
  });
}

/**
 * Exchanges a code once for the connection's first tokens; a code is deleted when it is read, so a failed or repeated exchange spends it.
 * @param fields The form.
 * @param options The endpoints' options.
 * @returns The token response, or the refusal.
 */
async function exchange(
  fields: Readonly<Record<string, string>>,
  options: OauthOptions,
): Promise<Response> {
  const sent = Exchange.safeParse(fields);
  if (!sent.success) return refuse(options, 'oauth.token', 'invalid_request');
  const taken = await options.store.take(hashOf(sent.data.code));
  if (!taken.ok) return failed(options, 'oauth.token', taken.error);
  const code = taken.value;
  if (code === undefined || !redeemable(code, sent.data, (options.now ?? Date.now)())) {
    return refuse(options, 'oauth.token', 'invalid_grant');
  }
  return issue(options, async (minted) => {
    const connected = await options.store.connect(code, minted);
    return connected.ok ? ok(code.access) : connected;
  });
}

/**
 * Answers the token endpoint: a code exchange or a refresh, which rotates both tokens; a client authenticates with nothing but its PKCE verifier or refresh token.
 * @param request The request.
 * @param address The client address.
 * @param options The endpoints' options.
 * @returns The token response, or the refusal.
 */
async function token(request: Request, address: string, options: OauthOptions): Promise<Response> {
  const tooMany = limited(options.limits.token, address);
  if (tooMany !== undefined) return tooMany;
  const fields = await formOf(request, options.maxBodyBytes);
  if (!fields.ok) return refuse(options, 'oauth.token', 'invalid_request');
  const grant = fields.value['grant_type'];
  if (grant === 'authorization_code') return exchange(fields.value, options);
  if (grant !== 'refresh_token') return refuse(options, 'oauth.token', 'unsupported_grant_type');
  const sent = Refresh.safeParse(fields.value);
  if (!sent.success) return refuse(options, 'oauth.token', 'invalid_request');
  const { refresh_token: refresh, client_id: clientId } = sent.data;
  return issue(options, (minted) => options.store.rotate(hashOf(refresh), clientId, minted));
}

/**
 * Revokes a token of a client (RFC 7009): its access or refresh token ends the whole connection, so neither works again. A token the client does not hold, or one already revoked, is answered the same, so the answer tells nothing of other tokens; `token_type_hint` is not needed, since both kinds are looked up.
 * @param request The request.
 * @param address The client address.
 * @param options The endpoints' options.
 * @returns The empty 200 answer, or the refusal.
 */
async function revoke(request: Request, address: string, options: OauthOptions): Promise<Response> {
  const tooMany = limited(options.limits.token, address);
  if (tooMany !== undefined) return tooMany;
  const fields = await formOf(request, options.maxBodyBytes);
  const sent = Revocation.safeParse(fields.ok ? fields.value : undefined);
  if (!sent.success) return refuse(options, 'oauth.revoke', 'invalid_request');
  const revoked = await options.store.revoke(hashOf(sent.data.token), sent.data.client_id);
  if (!revoked.ok) return failed(options, 'oauth.revoke', revoked.error);
  return answer({});
}

/**
 * Builds the OAuth endpoints that let an MCP client connect with only the address of `/mcp`: the two metadata documents, registration, the token endpoint and revocation, none behind sign-in. The member allows a connection on the console's `/authorize`.
 * @param options What they need.
 * @returns A function answering one request from one client address.
 */
export function createOauth(
  options: OauthOptions,
): (request: Request, address: string) => Promise<Response> {
  return async (request, address) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && resourcePaths.has(path)) return resourceMetadata(options);
    if (request.method === 'GET' && path === '/.well-known/oauth-authorization-server') {
      return serverMetadata(options);
    }
    if (request.method === 'POST' && path === '/oauth/register') {
      return register(request, address, options);
    }
    if (request.method === 'POST' && path === '/oauth/token')
      return token(request, address, options);
    if (request.method === 'POST' && path === '/oauth/revoke')
      return revoke(request, address, options);
    return Response.json({ code: 'error_route_not_found' }, { status: 404 });
  };
}
