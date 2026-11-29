import {
  err,
  ok,
  problem,
  Secret,
  type Fetcher,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { notSent, badAnswer, type Call } from '../client/mapping';
import { post } from '../client/rest';
import { errors } from '../error';
import { readKey, type ServiceKey } from './key';

/** Google's OAuth token endpoint. */
export const tokenEndpoint = 'https://oauth2.googleapis.com/token';

/** The scope this extension asks for: reading logs. */
export const loggingScope = 'https://www.googleapis.com/auth/logging.read';

/** Hands out an access token, exchanging a fresh one only when the cached one is within a minute of expiring. */
export interface TokenSource {
  readonly token: (signal: AbortSignal) => Promise<Result<Secret, ProviderError>>;
}

const call: Call = { operation: 'token.exchange', target: undefined };

const lifetimeSeconds = 3600;

const marginMilliseconds = 60_000;

const Granted = z.object({
  access_token: z.string().min(1).max(4096),
  expires_in: z.number().int().min(1).max(86_400),
});

/**
 * Encodes bytes or text as base64url without padding.
 * @param data The bytes or text.
 * @returns The encoded text.
 */
function base64url(data: string | ArrayBuffer): string {
  return Buffer.from(
    typeof data === 'string' ? Buffer.from(data, 'utf8') : new Uint8Array(data),
  ).toString('base64url');
}

/**
 * Signs the JWT a service account sends to ask for a token: RS256, for one scope, valid for an hour.
 * @param key The service account key.
 * @param issuedAt When it is signed, in unix seconds.
 * @param scope The OAuth scope the token is for.
 * @returns The signed JWT.
 */
export async function signAssertion(
  key: ServiceKey,
  issuedAt: number,
  scope: string,
): Promise<string> {
  const header = {
    alg: 'RS256',
    typ: 'JWT',
    ...(key.keyId === undefined ? {} : { kid: key.keyId }),
  };
  const claims = {
    iss: key.email,
    scope,
    aud: tokenEndpoint,
    iat: issuedAt,
    exp: issuedAt + lifetimeSeconds,
  };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key.signer,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${base64url(signature)}`;
}

/**
 * Exchanges a signed assertion for an access token.
 * @param fetch The guarded fetcher.
 * @param credentials The service account key.
 * @param now The clock, in milliseconds.
 * @param scope The OAuth scope the token is for.
 * @param signal Cancels the call.
 * @returns The token and when it expires, or the classified failure.
 */
async function exchange(
  fetch: Fetcher,
  credentials: Secret,
  now: () => number,
  scope: string,
  signal: AbortSignal,
): Promise<Result<{ readonly token: Secret; readonly expires: number }, ProviderError>> {
  const key = await readKey(credentials);
  if (!key.ok)
    return err(
      notSent(problem(errors, 'error_google_logging_credentials_invalid'), call, key.error),
    );
  const started = now();
  const assertion = await signAssertion(key.value, Math.floor(started / 1000), scope);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const answer = await post(
    { ...call, fetch, url: tokenEndpoint, headers, body, budget: 65_536 },
    signal,
  );
  if (!answer.ok) return answer;
  const granted = Granted.safeParse(answer.value.json);
  if (!granted.success)
    return err(
      badAnswer(
        call,
        granted.error.issues.map((issue) => issue.path.join('.')),
      ),
    );
  return ok({
    token: new Secret(granted.data.access_token),
    expires: started + granted.data.expires_in * 1000,
  });
}

/**
 * Builds a token source over a service account key.
 * @param credentials The JSON key file, as a secret.
 * @param fetch The guarded fetcher.
 * @param now The clock, in milliseconds.
 * @param scope The OAuth scope the token is for; reading logs unless set.
 * @returns The token source, which caches a token until a minute before it expires.
 */
export function tokenSource(
  credentials: Secret,
  fetch: Fetcher,
  now: () => number,
  scope: string = loggingScope,
): TokenSource {
  let cached: { readonly token: Secret; readonly expires: number } | undefined;
  return {
    token: async (signal) => {
      if (cached !== undefined && now() < cached.expires - marginMilliseconds)
        return ok(cached.token);
      const fresh = await exchange(fetch, credentials, now, scope, signal);
      if (!fresh.ok) return fresh;
      cached = fresh.value;
      return ok(fresh.value.token);
    },
  };
}
