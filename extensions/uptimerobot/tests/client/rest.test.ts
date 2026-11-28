import { describe, expect, test } from 'bun:test';
import { FetchRefused, type Fetcher } from '@edgar/core';
import { Secret } from '@edgar/core';
import { maximumBytes, session, transport, type Request } from '../../src/client/rest';

const request: Request = {
  operation: 'incidents.list',
  target: undefined,
  url: 'https://api.uptimerobot.com/v3/incidents?status=open',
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

/** UptimeRobot's documented rate limit answer: 429, code 000-014, and Retry-After in seconds. */
const limited = () =>
  new Response(
    JSON.stringify({
      code: '000-014',
      message: 'Too many requests',
      statusCode: 429,
      error: 'Too Many Requests',
    }),
    { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '30' } },
  );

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
      error: { code: 'error_uptimerobot_rate_limited', retry: 'temporary', progress: 'refused' },
    });
    expect(second).toMatchObject({
      ok: false,
      error: { code: 'error_uptimerobot_rate_limited', retry: 'temporary', progress: 'not_sent' },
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
      error: { code: 'error_uptimerobot_bad_answer', retry: 'permanent' },
    });
  });

  test('maps a 2xx that is not JSON to a bad answer', async () => {
    const fake = replay([new Response('<html>', { status: 200 })]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_uptimerobot_bad_answer', progress: 'bad_answer' },
    });
  });

  test('maps a network failure or a cancelled call to a temporary unavailable', async () => {
    const fake = replay([new TypeError('socket hang up')]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: {
        code: 'error_uptimerobot_unavailable',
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
      error: { code: 'error_uptimerobot_unavailable', retry: 'temporary' },
    });
  });

  test('maps a host the guard refused to a permanent refusal, never sent', async () => {
    const fake = replay([new FetchRefused('undeclared host')]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_uptimerobot_fetch_refused', retry: 'permanent', progress: 'not_sent' },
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
      error: { code: 'error_uptimerobot_redirected', retry: 'permanent' },
    });
    expect(redirect).toBe('manual');
  });

  test('maps a plain text 429 by its status', async () => {
    const plain = new Response('ThrottlerException: Too Many Requests', { status: 429 });
    const fake = replay([plain]);
    expect(await transport(fake.fetch, () => 0).send(request, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_uptimerobot_rate_limited', retry: 'temporary', vendorCode: undefined },
    });
  });

  test('refuses an answer over the budget of the call', async () => {
    const fake = replay([Response.json({ nextLink: null, data: [] })]);
    const small = await transport(fake.fetch, () => 0).send({ ...request, budget: 10 }, signal);
    expect(small).toMatchObject({ ok: false, error: { code: 'error_uptimerobot_bad_answer' } });
  });
});

describe('session', () => {
  test('sends the key as a bearer token to the version 3 API, and keeps it out of errors', async () => {
    let seen: Headers | undefined;
    let url = '';
    const key = 'u123456-read-only-key-never-logged';
    const fetch: Fetcher = async (target, init) => {
      [seen, url] = [new Headers(init.headers), target];
      return Response.json(
        { code: '000-005', message: 'The API key is invalid', statusCode: 401 },
        { status: 401 },
      );
    };
    const reader = session({ fetch, key: new Secret(key), now: () => 0 });
    const result = await reader.get(
      request,
      '/incidents',
      new URLSearchParams({ status: 'open' }),
      signal,
    );
    expect(url).toBe('https://api.uptimerobot.com/v3/incidents?status=open');
    expect(seen?.get('authorization')).toBe(`Bearer ${key}`);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_uptimerobot_unauthenticated',
        vendorCode: '000-005',
        retry: 'permanent',
      },
    });
    expect(JSON.stringify(result)).not.toContain(key);
  });
});
