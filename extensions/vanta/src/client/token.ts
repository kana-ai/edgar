import { err, ok, Secret, type Fetcher, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, refusedWrite, type Call } from './mapping';
import { transport, type Answer, type Request, type Transport } from './rest';

/** What a session is built from: the guarded fetcher, the OAuth application's id and secret, the API's base URL, the clock and whether the mount closes findings in Vanta. */
export interface SessionContext {
  readonly fetch: Fetcher;
  readonly clientId: string;
  readonly clientSecret: Secret;
  readonly base: string;
  readonly now: () => number;
  readonly write?: boolean;
}

/** Reads and writes Vanta's API with an access token it caches until a minute before it expires. */
export interface Session {
  readonly get: (
    call: Call,
    path: string,
    query: URLSearchParams,
    signal: AbortSignal,
  ) => Promise<Result<Answer, ProviderError>>;
  readonly post: (
    call: Call,
    path: string,
    body: unknown,
    signal: AbortSignal,
  ) => Promise<Result<Answer, ProviderError>>;
}

/** A token, when it expires in milliseconds, and whether Vanta granted it the write scope. */
interface Token {
  readonly token: Secret;
  readonly expires: number;
  readonly writable: boolean;
}

const tokenCall: Call = { operation: 'token.exchange', target: undefined };

const marginMilliseconds = 60_000;

const Granted = z.object({
  access_token: z.string().min(1).max(8192),
  expires_in: z.int().min(1).max(86_400),
  scope: z.string().max(1000).optional(),
});

/** The scope Edgar always asks for: reading every resource. */
export const readScope = 'vanta-api.all:read';

/** The scope Edgar adds when a mount closes findings in Vanta: deactivating them. */
export const writeScope = 'vanta-api.all:write';

/**
 * Exchanges the client credentials for an access token, as JSON, as Vanta asks; the token may write when the write scope was asked for and Vanta did not leave it out of what it granted.
 * @param context The credentials, the base URL and the clock.
 * @param http The transport.
 * @param scope The scopes asked for, separated by spaces.
 * @param signal Cancels the call.
 * @returns The token, when it expires and whether it may write, or the classified failure.
 */
async function exchange(
  context: SessionContext,
  http: Transport,
  scope: string,
  signal: AbortSignal,
): Promise<Result<Token, ProviderError>> {
  const started = context.now();
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  const url = `${context.base}/oauth/token`;
  const body = JSON.stringify({
    client_id: context.clientId,
    client_secret: context.clientSecret.reveal(),
    scope,
    grant_type: 'client_credentials',
  });
  const answer = await http.send({ ...tokenCall, url, method: 'POST', headers, body }, signal);
  if (!answer.ok) return answer;
  const granted = Granted.safeParse(answer.value.json);
  if (!granted.success)
    return err(
      badAnswer(
        tokenCall,
        granted.error.issues.map((issue) => issue.path.join('.')),
      ),
    );
  const expires = started + granted.data.expires_in * 1000;
  const writable =
    scope.split(' ').includes(writeScope) &&
    (granted.data.scope?.split(' ').includes(writeScope) ?? true);
  return ok({ token: new Secret(granted.data.access_token), expires, writable });
}

/**
 * Mints a token: read alone, or read and write when the mount closes findings, falling back to read alone when Vanta refuses the write scope so the feed still reads.
 * @param context The credentials, the base URL, the clock and whether the mount writes.
 * @param http The transport.
 * @param signal Cancels the calls.
 * @returns The token, or the classified failure.
 */
async function mint(
  context: SessionContext,
  http: Transport,
  signal: AbortSignal,
): Promise<Result<Token, ProviderError>> {
  if (context.write !== true) return exchange(context, http, readScope, signal);
  const both = await exchange(context, http, `${readScope} ${writeScope}`, signal);
  if (both.ok || !['error_vanta_denied', 'error_vanta_invalid'].includes(both.error.code))
    return both;
  return exchange(context, http, readScope, signal);
}

/**
 * Builds the session of one mount: one transport, one cached token, dropped when Vanta refuses it; Vanta keeps one live token per application, so a mount asks for a new one only when it must. A write needs a token Vanta granted the write scope.
 * @param context The fetcher, the credentials, the base URL, the clock and whether the mount writes.
 * @returns The session.
 */
export function session(context: SessionContext): Session {
  const http = transport(context.fetch, context.now);
  let cached: Token | undefined;
  const token = async (signal: AbortSignal): Promise<Result<Token, ProviderError>> => {
    if (cached !== undefined && context.now() < cached.expires - marginMilliseconds)
      return ok(cached);
    const fresh = await mint(context, http, signal);
    if (!fresh.ok) return fresh;
    cached = fresh.value;
    return fresh;
  };
  const send = async (request: Request, signal: AbortSignal) => {
    const answer = await http.send(request, signal);
    if (!answer.ok && answer.error.kind === 'unauthenticated') cached = undefined;
    return answer;
  };
  return {
    get: async (call, path, query, signal) => {
      const bearer = await token(signal);
      if (!bearer.ok) return bearer;
      const authorization = `Bearer ${bearer.value.token.reveal()}`;
      const headers = { accept: 'application/json', authorization };
      const url = `${context.base}${path}?${query.toString()}`;
      return send({ ...call, url, method: 'GET', headers }, signal);
    },
    post: async (call, path, body, signal) => {
      const bearer = await token(signal);
      if (!bearer.ok) return bearer;
      if (!bearer.value.writable) return err(refusedWrite(call, 'not_sent'));
      const authorization = `Bearer ${bearer.value.token.reveal()}`;
      const headers = {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization,
      };
      const answer = await send(
        {
          ...call,
          url: `${context.base}${path}`,
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        },
        signal,
      );
      if (!answer.ok && answer.error.code === 'error_vanta_denied')
        return err(refusedWrite(call, 'refused'));
      return answer;
    },
  };
}
