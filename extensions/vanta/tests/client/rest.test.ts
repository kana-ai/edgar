import { describe, expect, test } from 'bun:test';
import { FetchRefused, type Fetcher } from '@edgar/core';
import { maximumBytes, transport, type Request } from '../../src/client/rest';

const request: Request = {
  operation: 'tests.list',
  target: undefined,
  url: 'https://app.vanta.dev/api/public/v1/issues/export?page=0',
  method: 'GET',
  headers: { authorization: 'Bearer test-token-never-logged' },
};

const signal = new AbortController().signal;

/**
 * Builds a fake fetcher that answers each call with the next response, or rejects with the next error.
 * @param answers The responses or errors, in order.
 * @returns The fetcher and the URLs it received.
 */
function replay(answers: readonly (Response | Error)[]) {
  const sent: string[] = [];
  const queue = [...answers];
  const fetch: Fetcher = async (url) => {
    sent.push(url);
    const next = queue.shift();
    if (next === undefined) throw new Error(`no answer left for ${url}`);
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetch, sent };
}

/** A rate limit answer: 429 with Retry-After in seconds; Vanta documents the status, and its headers may leave Retry-After out. */
const limited = () =>
  new Response(JSON.stringify({ error: 'Too many requests' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '30' },
  });

describe('transport', () => {
  test('returns the JSON of a 2xx answer with its size', async () => {
    const fake = replay([Response.json([{ id: 1 }])]);
    const result = await transport(fake.fetch, () => 0).send(request, signal);
    expect(result).toMatchObject({ ok: true, value: { json: [{ id: 1 }], bytes: 10 } });
  });

  test('holds every call until Retry-After passes, then sends again', async () => {
    let now = Date.parse('2026-11-28T10:00:00Z');
    const fake = replay([limited(), Response.json([])]);
    const http = transport(fake.fetch, () => now);
    const first = await http.send(request, signal);
    const second = await http.send(request, signal);
    now += 30_000;
    const third = await http.send(request, signal);
    expect(first).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_rate_limited', retry: 'temporary', progress: 'refused' },
    });
    expect(second).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_rate_limited', retry: 'temporary', progress: 'not_sent' },
    });
    expect(third.ok).toBe(true);
    expect(fake.sent).toHaveLength(2);
  });

  test('does not hold after a 429 with no Retry-After', async () => {
    const bare = new Response('{}', { status: 429 });
    const fake = replay([bare, Response.json([])]);
    const http = transport(fake.fetch, () => 0);
    await http.send(request, signal);
    expect((await http.send(request, signal)).ok).toBe(true);
  });

  test('maps a body over the cap to a bad answer', async () => {
    const fake = replay([new Response(new Uint8Array(maximumBytes + 1), { status: 200 })]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_bad_answer', retry: 'permanent' },
    });
  });

  test('takes a 202 with no body, as Vanta answers a deactivation, as an empty answer', async () => {
    const fake = replay([new Response(null, { status: 202 })]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: true,
      value: { json: undefined, bytes: 0 },
    });
  });

  test('maps a 2xx that is not JSON to a bad answer', async () => {
    const fake = replay([new Response('<html>', { status: 200 })]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_bad_answer', progress: 'bad_answer' },
    });
  });

  test('maps a network failure or a cancelled call to a temporary unavailable', async () => {
    const fake = replay([new TypeError('socket hang up')]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: {
        code: 'error_vanta_unavailable',
        retry: 'temporary',
        progress: 'sent_without_answer',
      },
    });
  });

  test('passes the caller signal and a timeout to the fetcher', async () => {
    const cancelled = AbortSignal.abort();
    const fetch: Fetcher = async (_url, init) => {
      init.signal?.throwIfAborted();
      return Response.json([]);
    };
    expect(await transport(fetch, () => 0).send(request, cancelled)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_unavailable', retry: 'temporary' },
    });
  });

  test('maps a host the guard refused to a permanent refusal, never sent', async () => {
    const fake = replay([new FetchRefused('undeclared host')]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_fetch_refused', retry: 'permanent', progress: 'not_sent' },
    });
  });

  test('sends with manual redirects and never follows one', async () => {
    let redirect: string | undefined;
    const fetch: Fetcher = async (_url, init) => {
      redirect = init.redirect;
      return new Response(null, { status: 302, headers: { location: 'https://example.com/' } });
    };
    expect(await transport(fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_redirected', retry: 'permanent' },
    });
    expect(redirect).toBe('manual');
  });
});
