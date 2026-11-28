import { describe, expect, test } from 'bun:test';
import { createClient } from '@edgar/contracts';
import { assertionHeader, forwarding } from '#web/library/api/identity';
import { account } from '#tests/fixtures/workspace';

/**
 * Builds a fake fetch that answers the account and records each request's headers and cache mode.
 * @param seen Where each request is recorded.
 * @returns The fake fetch.
 */
function recording(seen: { headers: Headers; cache: RequestCache | undefined }[]): typeof fetch {
  return Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ headers: new Headers(init?.headers), cache: init?.cache });
      return Response.json({ ok: true, value: account });
    },
    { preconnect: fetch.preconnect },
  );
}

describe('forwarding', () => {
  test('passes the assertion the request came with on to edgard, uncached', async () => {
    const seen: { headers: Headers; cache: RequestCache | undefined }[] = [];
    const incoming = new Headers({ [assertionHeader]: 'header.payload.signature', cookie: 'a=b' });
    const client = createClient({
      origin: 'https://edgar.example.com',
      fetch: forwarding(incoming, recording(seen)),
    });
    const outcome = await client.call('account', {});
    expect(outcome.ok).toBe(true);
    expect(seen[0]?.headers.get(assertionHeader)).toBe('header.payload.signature');
    expect(seen[0]?.headers.get('accept')).toBe('application/json');
    expect(seen[0]?.headers.get('cookie')).toBeNull();
    expect(seen[0]?.cache).toBe('no-store');
  });

  test('a request without an assertion reaches edgard without one', async () => {
    const seen: { headers: Headers; cache: RequestCache | undefined }[] = [];
    const client = createClient({
      origin: 'https://edgar.example.com',
      fetch: forwarding(new Headers(), recording(seen)),
    });
    await client.call('account', {});
    expect(seen[0]?.headers.has(assertionHeader)).toBe(false);
  });
});
