import { err, ok, Secret, type Fetcher, type ProviderError, type Result } from '@edgar/core';
import { z } from 'zod';
import { badAnswer, type Call } from './mapping';
import { transport, type Answer, type Transport } from './rest';

/** What a session is built from: the guarded fetcher, the OAuth application's id and secret, the API's base URL and the clock. */
export interface SessionContext {
  readonly fetch: Fetcher;
  readonly clientId: string;
  readonly clientSecret: Secret;
  readonly base: string;
  readonly now: () => number;
}

/** Reads Vanta's API with an access token it caches until a minute before it expires. */
export interface Session {
  readonly get: (
    call: Call,
    path: string,
    query: URLSearchParams,
    signal: AbortSignal,
  ) => Promise<Result<Answer, ProviderError>>;
}

/** A token and when it expires, in milliseconds. */
interface Token {
  readonly token: Secret;
  readonly expires: number;
}

const tokenCall: Call = { operation: 'token.exchange', target: undefined };

const marginMilliseconds = 60_000;

const Granted = z.object({
  access_token: z.string().min(1).max(8192),
  expires_in: z.int().min(1).max(86_400),
});

/** The one scope Edgar asks for: reading every resource, never writing. */
export const readScope = 'vanta-api.all:read';

/**
 * Exchanges the client credentials for an access token, as JSON, as Vanta asks.
 * @param context The credentials, the base URL and the clock.
 * @param http The transport.
 * @param signal Cancels the call.
 * @returns The token and when it expires, or the classified failure.
 */
async function exchange(
  context: SessionContext,
  http: Transport,
  signal: AbortSignal,
): Promise<Result<Token, ProviderError>> {
  const started = context.now();
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  const url = `${context.base}/oauth/token`;
  const body = JSON.stringify({
    client_id: context.clientId,
    client_secret: context.clientSecret.reveal(),
    scope: readScope,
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
  return ok({ token: new Secret(granted.data.access_token), expires });
}

/**
 * Builds the session of one mount: one transport, one cached token, dropped when Vanta refuses it; Vanta keeps one live token per application, so a mount asks for a new one only when it must.
 * @param context The fetcher, the credentials, the base URL and the clock.
 * @returns The session.
 */
export function session(context: SessionContext): Session {
  const http = transport(context.fetch, context.now);
  let cached: Token | undefined;
  const token = async (signal: AbortSignal): Promise<Result<Secret, ProviderError>> => {
    if (cached !== undefined && context.now() < cached.expires - marginMilliseconds)
      return ok(cached.token);
    const fresh = await exchange(context, http, signal);
    if (!fresh.ok) return fresh;
    cached = fresh.value;
    return ok(fresh.value.token);
  };
  return {
    get: async (call, path, query, signal) => {
      const bearer = await token(signal);
      if (!bearer.ok) return bearer;
      const headers = {
        accept: 'application/json',
        authorization: `Bearer ${bearer.value.reveal()}`,
      };
      const url = `${context.base}${path}?${query.toString()}`;
      const answer = await http.send({ ...call, url, method: 'GET', headers }, signal);
      if (!answer.ok && answer.error.kind === 'unauthenticated') cached = undefined;
      return answer;
    },
  };
}
