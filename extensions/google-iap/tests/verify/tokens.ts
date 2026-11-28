import type { Fetcher } from '@edgar/core';
import { issuer } from '../../src/verify/assertion';

/** The audience the test tokens are issued for. */
export const audience = '/projects/123/global/backendServices/456';

/** The time every test runs at, in milliseconds. */
export const now = Date.parse('2026-11-28T12:00:00Z');

/** A fresh ES256 key pair for one test file. */
export const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
  'sign',
  'verify',
]);

/** Another key pair, for a token signed by someone other than IAP. */
export const stranger = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify'],
);

/**
 * Encodes a value as base64url JSON.
 * @param value The value.
 * @returns The encoded segment.
 */
export function segment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** The claims of a valid assertion at `now`. */
export const validClaims = {
  iss: issuer,
  aud: audience,
  exp: now / 1000 + 600,
  iat: now / 1000 - 10,
  sub: 'accounts.google.com:1234',
  email: 'One@Example.com',
  hd: 'example.com',
};

/**
 * Signs a token with ES256.
 * @param claims The payload.
 * @param options The signing key, the key id and the header algorithm.
 * @returns The compact token.
 */
export async function sign(
  claims: object,
  options: { readonly key?: CryptoKey; readonly kid?: string; readonly alg?: string } = {},
): Promise<string> {
  const head = segment({ alg: options.alg ?? 'ES256', kid: options.kid ?? 'key-1', typ: 'JWT' });
  const body = segment(claims);
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    options.key ?? pair.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${Buffer.from(signature).toString('base64url')}`;
}

/**
 * Builds the key set body IAP's endpoint would serve.
 * @param keys The key ids and their public keys.
 * @returns The JSON text.
 */
export async function keySetBody(keys: readonly (readonly [string, CryptoKey])[]): Promise<string> {
  const entries = await Promise.all(
    keys.map(async ([kid, key]) => ({
      ...(await crypto.subtle.exportKey('jwk', key)),
      kid,
      alg: 'ES256',
      use: 'sig',
    })),
  );
  return JSON.stringify({ keys: entries });
}

/** A fake fetcher that records each URL and request, and answers from a list of responses. */
export interface FakeFetch {
  readonly fetch: Fetcher;
  readonly calls: { readonly url: string; readonly init: RequestInit }[];
}

/**
 * Builds a fake fetcher.
 * @param answer Makes the response for each call.
 * @returns The fetcher and its call record.
 */
export function fakeFetch(answer: () => Promise<Response>): FakeFetch {
  const calls: { readonly url: string; readonly init: RequestInit }[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return answer();
    },
  };
}
