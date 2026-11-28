import { describe, expect, test } from 'bun:test';
import { createKeySet } from '../../src/verify/keys';
import { iapAuthentication, verifyAssertion } from '../../src/verify/assertion';
import {
  audience,
  fakeFetch,
  keySetBody,
  now,
  pair,
  segment,
  sign,
  stranger,
  validClaims,
} from './tokens';

const body = await keySetBody([['key-1', pair.publicKey]]);

/**
 * Builds verifier options over a fresh key set.
 * @param domains The allowed domains.
 * @returns The options.
 */
function options(domains?: readonly string[]): Parameters<typeof verifyAssertion>[1] {
  const keys = createKeySet({
    fetch: fakeFetch(async () => new Response(body)).fetch,
    now: () => now,
  });
  return { audience, domains, keys, now: () => now };
}

const valid = await sign(validClaims);
const unsignedHeader = segment({ alg: 'none', kid: 'key-1' });
const hmacSigned = `${segment({ alg: 'HS256', kid: 'key-1' })}.${segment(validClaims)}.c2lnbmF0dXJl`;

describe('verifyAssertion', () => {
  test('accepts a valid token and yields its subject and lowercased email', async () => {
    expect(await verifyAssertion(valid, options(['example.com']))).toEqual({
      ok: true,
      value: { subject: 'accounts.google.com:1234', email: 'one@example.com' },
    });
  });

  test.each([
    [
      'another audience',
      sign({ ...validClaims, aud: '/projects/1/global/backendServices/2' }),
      'error_iap_audience_refused',
    ],
    [
      'another issuer',
      sign({ ...validClaims, iss: 'https://accounts.google.com' }),
      'error_iap_issuer_refused',
    ],
    ['an expired token', sign({ ...validClaims, exp: now / 1000 - 31 }), 'error_iap_expired'],
    [
      'an issue time beyond the skew',
      sign({ ...validClaims, iat: now / 1000 + 31 }),
      'error_iap_issued_in_future',
    ],
    [
      'alg none',
      Promise.resolve(`${unsignedHeader}.${segment(validClaims)}.`),
      'error_iap_assertion_malformed',
    ],
    [
      'alg none with a signature',
      Promise.resolve(`${unsignedHeader}.${segment(validClaims)}.c2ln`),
      'error_iap_algorithm_refused',
    ],
    ['HS256 keyed with the public key', Promise.resolve(hmacSigned), 'error_iap_algorithm_refused'],
    [
      'a self-signed token',
      sign(validClaims, { key: stranger.privateKey }),
      'error_iap_signature_invalid',
    ],
    ['an unknown key id', sign(validClaims, { kid: 'key-9' }), 'error_iap_key_unknown'],
    [
      'an account outside the domains',
      sign({ ...validClaims, hd: 'other.com' }),
      'error_iap_domain_refused',
    ],
    [
      'an account with no domain',
      sign({ ...validClaims, hd: undefined }),
      'error_iap_domain_refused',
    ],
    [
      'a claim set with no subject',
      sign({ ...validClaims, sub: undefined }),
      'error_iap_assertion_malformed',
    ],
    ['two parts', Promise.resolve('abc.def'), 'error_iap_assertion_malformed'],
    [
      'an external identity',
      sign({ ...validClaims, gcip: { firebase: { sign_in_provider: 'password' } } }),
      'error_iap_external_identity',
    ],
    [
      'a token over the size cap',
      Promise.resolve(`${'a'.repeat(9_000)}.b.c`),
      'error_iap_assertion_malformed',
    ],
  ])('refuses %s', async (_case, token, code) => {
    expect(await verifyAssertion(await token, options(['example.com']))).toMatchObject({
      ok: false,
      error: { code },
    });
  });

  test('skips the domain check when no domains are configured', async () => {
    const token = await sign({ ...validClaims, hd: undefined });
    expect((await verifyAssertion(token, options())).ok).toBe(true);
  });
});

describe('iapAuthentication', () => {
  test.each([
    ['no assertion header', new Headers(), 'error_iap_assertion_missing'],
    [
      'only the email header IAP adds',
      new Headers({ 'x-goog-authenticated-user-email': 'accounts.google.com:one@example.com' }),
      'error_iap_assertion_missing',
    ],
  ])('refuses a request with %s', async (_case, headers, code) => {
    expect(await iapAuthentication(options())(headers)).toMatchObject({
      ok: false,
      error: { code },
    });
  });

  test('reads the assertion header only', async () => {
    const headers = new Headers({ 'x-goog-iap-jwt-assertion': valid });
    expect(await iapAuthentication(options())(headers)).toMatchObject({
      ok: true,
      value: { email: 'one@example.com' },
    });
  });
});
