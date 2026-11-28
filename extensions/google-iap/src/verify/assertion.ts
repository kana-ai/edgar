import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type Authentication,
  type Problem,
  type Result,
  type VerifiedIdentity,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';
import type { KeySet } from './keys';

/** The header IAP puts its signed assertion in; the only header this extension reads. */
const assertionHeader = 'x-goog-iap-jwt-assertion';

/** The issuer every IAP assertion names. */
export const issuer = 'https://cloud.google.com/iap';

const skewSeconds = 30;
const maximumLength = 8_192;
const segment = /^[A-Za-z0-9_-]+$/;

const Header = z.object({ alg: z.string().max(20), kid: z.string().min(1).max(200) });

const Claims = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  iat: z.number(),
  sub: z.string().min(1).max(255),
  email: z.string().max(254).toLowerCase().pipe(z.email()),
  hd: z.string().optional(),
  gcip: z.unknown().optional(),
});

/** What an assertion is checked against: the backend service audience, the allowed domains, the keys and a clock in milliseconds. */
export interface VerifierOptions {
  readonly audience: string;
  readonly domains: readonly string[] | undefined;
  readonly keys: KeySet;
  readonly now: () => number;
}

/**
 * Builds the failure of a token that does not parse.
 * @param reason Which part is wrong, never the token itself.
 * @returns The problem.
 */
function malformed(reason: string): Problem {
  return problem(errors, 'error_iap_assertion_malformed', { reason });
}

/**
 * Decodes one base64url segment of the token as JSON.
 * @param text The segment.
 * @param part Its name, for the message.
 * @returns The decoded value, or a failure.
 */
function decodeJson(text: string, part: string): Result<unknown, Problem> {
  return fromThrowing(
    (): unknown => JSON.parse(Buffer.from(text, 'base64url').toString('utf8')),
    () => malformed(`the ${part} is not base64url JSON`),
  );
}

/**
 * Checks the claims of a signed token against the issuer, audience, time window and domains.
 * @param claims The token's payload.
 * @param options What to check against.
 * @returns The verified identity, or the first check that failed.
 */
function checkClaims(claims: unknown, options: VerifierOptions): Result<VerifiedIdentity, Problem> {
  const parsed = Claims.safeParse(claims);
  if (!parsed.success) return err(malformed('the claims lack iss, aud, exp, iat, sub or email'));
  const { iss, aud, exp, iat, sub, email, hd, gcip } = parsed.data;
  const now = options.now() / 1000;
  if (iss !== issuer) return err(problem(errors, 'error_iap_issuer_refused'));
  if (aud !== options.audience) return err(problem(errors, 'error_iap_audience_refused'));
  if (exp <= now - skewSeconds) return err(problem(errors, 'error_iap_expired'));
  if (iat > now + skewSeconds) return err(problem(errors, 'error_iap_issued_in_future'));
  if (gcip !== undefined) return err(problem(errors, 'error_iap_external_identity'));
  if (options.domains !== undefined && (hd === undefined || !options.domains.includes(hd))) {
    return err(problem(errors, 'error_iap_domain_refused'));
  }
  return ok({ subject: sub, email });
}

/**
 * Verifies an IAP assertion: ES256 only, a current IAP key, then the claims.
 * @param token The assertion.
 * @param options What to check against.
 * @returns The verified identity, or the first check that failed.
 */
export async function verifyAssertion(
  token: string,
  options: VerifierOptions,
): Promise<Result<VerifiedIdentity, Problem>> {
  const parts = token.split('.');
  const [header, payload, signature] = parts;
  if (token.length > maximumLength || parts.length !== 3) return err(malformed('not three parts'));
  if (header === undefined || payload === undefined || signature === undefined) {
    return err(malformed('not three parts'));
  }
  if (![header, payload, signature].every((part) => segment.test(part))) {
    return err(malformed('a part is not base64url'));
  }
  const decoded = decodeJson(header, 'header');
  if (!decoded.ok) return decoded;
  const parsedHeader = Header.safeParse(decoded.value);
  if (!parsedHeader.success) return err(malformed('the header lacks alg or kid'));
  const algorithm = parsedHeader.data.alg;
  if (algorithm !== 'ES256')
    return err(problem(errors, 'error_iap_algorithm_refused', { algorithm }));
  const key = await options.keys.find(parsedHeader.data.kid);
  if (!key.ok) return key;
  const verified = await fromPromise(
    () =>
      crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key.value,
        Buffer.from(signature, 'base64url'),
        new TextEncoder().encode(`${header}.${payload}`),
      ),
    () => malformed('the signature does not decode'),
  );
  if (!verified.ok) return verified;
  if (!verified.value) return err(problem(errors, 'error_iap_signature_invalid'));
  const claims = decodeJson(payload, 'payload');
  return claims.ok ? checkClaims(claims.value, options) : claims;
}

/**
 * Builds the authentication capability: reads only the IAP assertion header and verifies it.
 * @param options What to check against.
 * @returns The capability.
 */
export function iapAuthentication(options: VerifierOptions): Authentication {
  return async (headers) => {
    const token = headers.get(assertionHeader);
    return token === null
      ? err(problem(errors, 'error_iap_assertion_missing'))
      : verifyAssertion(token, options);
  };
}
