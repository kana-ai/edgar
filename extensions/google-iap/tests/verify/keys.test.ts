import { describe, expect, test } from 'bun:test';
import { createKeySet, keySetURL } from '../../src/verify/keys';
import { fakeFetch, keySetBody, now, pair, stranger } from './tokens';

const body = await keySetBody([['key-1', pair.publicKey]]);

describe('createKeySet', () => {
  test('fetches the keys once from the IAP host over https, with no redirects', async () => {
    const fake = fakeFetch(async () => new Response(body));
    const keys = createKeySet({ fetch: fake.fetch, now: () => now });
    const found = await Promise.all([keys.find('key-1'), keys.find('key-1')]);
    await keys.find('key-1');
    expect(found.map((result) => result.ok)).toEqual([true, true]);
    expect(fake.calls.map((call) => [call.url, call.init.redirect])).toEqual([
      [keySetURL, 'error'],
    ]);
    expect(keySetURL.startsWith('https://')).toBe(true);
  });

  test('fetches again for an unknown key id, then picks up a rotated key', async () => {
    const bodies = [body, await keySetBody([['key-2', stranger.publicKey]])];
    const fake = fakeFetch(async () => new Response(bodies.shift()));
    const clock = { at: now };
    const keys = createKeySet({ fetch: fake.fetch, now: () => clock.at });
    await keys.find('key-1');
    clock.at += 60_000;
    expect((await keys.find('key-2')).ok).toBe(true);
    expect(fake.calls).toHaveLength(2);
  });

  test('refuses an unknown key id without fetching again within 30 seconds', async () => {
    const fake = fakeFetch(async () => new Response(body));
    const keys = createKeySet({ fetch: fake.fetch, now: () => now });
    await keys.find('key-1');
    expect(await keys.find('forged')).toMatchObject({
      ok: false,
      error: { code: 'error_iap_key_unknown' },
    });
    expect(fake.calls).toHaveLength(1);
  });

  test('fetches again once the keys are an hour old', async () => {
    const fake = fakeFetch(async () => new Response(body));
    const clock = { at: now };
    const keys = createKeySet({ fetch: fake.fetch, now: () => clock.at });
    await keys.find('key-1');
    clock.at += 3_600_000;
    await keys.find('key-1');
    expect(fake.calls).toHaveLength(2);
  });

  test('serves keys up to 24 hours old while fetching fails, fetching at most every 30 seconds', async () => {
    const answers = [async () => new Response(body)];
    const fake = fakeFetch(async () =>
      (answers.shift() ?? (async () => new Response('', { status: 500 })))(),
    );
    const clock = { at: now };
    const keys = createKeySet({ fetch: fake.fetch, now: () => clock.at });
    await keys.find('key-1');
    clock.at += 3_600_000;
    const stale = await Promise.all([keys.find('key-1'), keys.find('key-1')]);
    const again = await keys.find('key-1');
    clock.at += 86_400_000;
    expect({
      stale: stale.map((result) => result.ok),
      again: again.ok,
      fetches: fake.calls.length,
      expired: await keys.find('key-1'),
    }).toMatchObject({
      stale: [true, true],
      again: true,
      fetches: 2,
      expired: { ok: false, error: { code: 'error_iap_keys_unavailable' } },
    });
  });

  test.each([
    ['a body over the size cap', async () => new Response('x'.repeat(70_000))],
    [
      'a redirect',
      async () => new Response(null, { status: 302, headers: { location: 'https://example.com' } }),
    ],
    ['a server error', async () => new Response('', { status: 500 })],
    ['a timeout', async () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['a body that is not JSON', async () => new Response('<html>')],
    ['an empty key set', async () => new Response('{"keys":[]}')],
    [
      'a key that is not P-256',
      async () => new Response('{"keys":[{"kid":"k","kty":"RSA","n":"x","e":"AQAB"}]}'),
    ],
  ])('turns %s into a failure, never an empty key set', async (_case, answer) => {
    const keys = createKeySet({ fetch: fakeFetch(answer).fetch, now: () => now });
    expect(await keys.find('key-1')).toMatchObject({
      ok: false,
      error: { code: 'error_iap_keys_unavailable' },
    });
  });
});
