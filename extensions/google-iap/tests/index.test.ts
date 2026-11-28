import { describe, expect, test } from 'bun:test';
import { FetchRefused, guardedFetch } from '@edgar/core';
import { googleIap } from '../src/index';
import { keySetURL } from '../src/verify/keys';
import { fakeFetch, keySetBody, pair, sign, validClaims } from './verify/tokens';

const environment = { GOOGLE_IAP_AUDIENCE: validClaims.aud };

describe('googleIap', () => {
  test.each([
    [{ GOOGLE_IAP_AUDIENCE: 'edgar.example.com' }, false],
    [{}, false],
    [environment, true],
  ])('checks the audience variable %o', (variables, accepted) => {
    expect(googleIap.definition.environment.safeParse(variables).success).toBe(accepted);
  });

  test.each([
    [undefined, true],
    [{ domains: ['example.com'] }, true],
    [{ domains: [] }, false],
    [{ audience: 'x' }, false],
  ])('checks its options %o', (options, accepted) => {
    expect(googleIap.definition.options.safeParse(options).success).toBe(accepted);
  });

  test('declares only the key host, so its fetch refuses any other host', async () => {
    expect(googleIap.definition.hosts).toEqual([new URL(keySetURL).host]);
    const fake = fakeFetch(async () => new Response('{}'));
    const guarded = guardedFetch(googleIap.definition.hosts ?? [], fake.fetch);
    const refused = await guarded('https://keys.example.com/jwk', {}).then(
      () => 'sent',
      (thrown: unknown) => thrown instanceof FetchRefused,
    );
    expect(refused).toBe(true);
    await guarded(keySetURL, {});
    expect(fake.calls.map((seen) => seen.url)).toEqual([keySetURL]);
  });

  test('mounts an authentication capability that verifies a fresh assertion', async () => {
    const body = await keySetBody([['key-1', pair.publicKey]]);
    const fake = fakeFetch(async () => new Response(body));
    const seconds = Date.now() / 1000;
    const token = await sign({ ...validClaims, iat: seconds, exp: seconds + 600 });
    const authentication = googleIap({ domains: ['example.com'] }).authentication?.({
      environment,
      fetch: fake.fetch,
    });
    const headers = new Headers({ 'x-goog-iap-jwt-assertion': token });
    expect(authentication?.ok && (await authentication.value(headers))).toEqual({
      ok: true,
      value: { subject: validClaims.sub, email: 'one@example.com' },
    });
  });
});
