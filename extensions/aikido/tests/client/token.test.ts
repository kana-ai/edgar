import { describe, expect, test } from 'bun:test';
import { Secret, type Fetcher } from '@edgar/core';
import { session } from '../../src/client/token';

const signal = new AbortController().signal;
const secret = 'aikido-secret-never-logged';
const call = { operation: 'issues.export', target: undefined };
const write = { operation: 'issues.ignore', target: '1001' };

/** Aikido's documented token answer, with a fake token. */
const granted = (token: string) =>
  Response.json({ access_token: token, expires_in: 3600, token_type: 'bearer' });

/**
 * Builds a fake fetcher that answers each call with the next response, and records what it was sent.
 * @param answers The responses, in order.
 * @returns The fetcher and what it received.
 */
function replay(answers: readonly Response[]) {
  const sent: { readonly url: string; readonly headers: Headers; readonly body: unknown }[] = [];
  const queue = [...answers];
  const fetch: Fetcher = async (url, init) => {
    sent.push({ url, headers: new Headers(init.headers), body: init.body });
    const next = queue.shift();
    if (next === undefined) throw new Error(`no answer left for ${url}`);
    return next;
  };
  return { fetch, sent };
}

/**
 * Builds a session over a fake fetcher and a clock the test moves.
 * @param answers The responses, in order.
 * @returns The session, what the fetcher received, and the clock.
 */
function sessionOf(answers: readonly Response[]) {
  const fake = replay(answers);
  const clock = { now: Date.parse('2026-11-28T10:00:00Z') };
  const reader = session({
    fetch: fake.fetch,
    clientId: 'client-123',
    clientSecret: new Secret(secret),
    base: 'https://app.aikido.dev',
    now: () => clock.now,
  });
  return { reader, fake, clock };
}

describe('session', () => {
  test('asks for a token with HTTP Basic credentials, then reads with the bearer token', async () => {
    const { reader, fake } = sessionOf([granted('jwt-one'), Response.json([])]);
    const result = await reader.get(
      call,
      '/api/public/v1/issues/export',
      new URLSearchParams({ page: '0' }),
      signal,
    );
    expect(result.ok).toBe(true);
    expect(fake.sent[0]?.url).toBe('https://app.aikido.dev/api/oauth/token');
    expect(fake.sent[0]?.headers.get('authorization')).toBe(
      `Basic ${Buffer.from(`client-123:${secret}`).toString('base64')}`,
    );
    expect(fake.sent[0]?.body).toBe('{"grant_type":"client_credentials"}');
    expect(fake.sent[1]?.url).toBe('https://app.aikido.dev/api/public/v1/issues/export?page=0');
    expect(fake.sent[1]?.headers.get('authorization')).toBe('Bearer jwt-one');
  });

  test('keeps the token until a minute before it expires', async () => {
    const { reader, fake, clock } = sessionOf([
      granted('jwt-one'),
      Response.json([]),
      Response.json([]),
      granted('jwt-two'),
      Response.json([]),
    ]);
    await reader.get(call, '/x', new URLSearchParams(), signal);
    clock.now += 3_500_000;
    await reader.get(call, '/x', new URLSearchParams(), signal);
    clock.now += 50_000;
    await reader.get(call, '/x', new URLSearchParams(), signal);
    expect(
      fake.sent.map((sent) =>
        sent.headers.get('authorization')?.split(' ')[0] === 'Basic'
          ? 'Basic'
          : sent.headers.get('authorization'),
      ),
    ).toEqual(['Basic', 'Bearer jwt-one', 'Bearer jwt-one', 'Basic', 'Bearer jwt-two']);
  });

  test('drops a token Aikido refuses, so the next read asks for a new one', async () => {
    const { reader, fake } = sessionOf([
      granted('jwt-one'),
      new Response('{}', { status: 401 }),
      granted('jwt-two'),
      Response.json([]),
    ]);
    const refused = await reader.get(call, '/x', new URLSearchParams(), signal);
    const again = await reader.get(call, '/x', new URLSearchParams(), signal);
    expect(refused).toMatchObject({ ok: false, error: { code: 'error_aikido_unauthenticated' } });
    expect(again.ok).toBe(true);
    expect(fake.sent[3]?.headers.get('authorization')).toBe('Bearer jwt-two');
  });

  test('maps the documented refusal of bad credentials, without the secret in it', async () => {
    const refusal = Response.json(
      {
        error: 'invalid_request',
        error_description: 'The provided client credentials are invalid',
      },
      { status: 400 },
    );
    const { reader } = sessionOf([refusal]);
    const result = await reader.get(call, '/x', new URLSearchParams(), signal);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_aikido_unauthenticated',
        vendorCode: 'invalid_request',
        operation: 'token.exchange',
        retry: 'permanent',
      },
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  test('puts JSON with the bearer token', async () => {
    const { reader, fake } = sessionOf([granted('jwt-one'), Response.json({ status: 'ok' })]);
    const body = { reason: 'Accepted for now.' };
    const result = await reader.put(write, '/api/public/v1/issues/1001/ignore', body, signal);
    expect(result).toMatchObject({ ok: true, value: { json: { status: 'ok' } } });
    expect(fake.sent[1]?.url).toBe('https://app.aikido.dev/api/public/v1/issues/1001/ignore');
    expect(fake.sent[1]?.headers.get('authorization')).toBe('Bearer jwt-one');
    expect(fake.sent[1]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(fake.sent[1]?.body))).toEqual(body);
  });

  test('maps a write Aikido forbids to the write refusal', async () => {
    const forbidden = Response.json({ reason_phrase: 'Forbidden' }, { status: 403 });
    const { reader } = sessionOf([granted('jwt-one'), forbidden]);
    expect(await reader.put(write, '/api/public/v1/issues/1001/ignore', {}, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_write_refused', retry: 'permanent', progress: 'refused' },
    });
  });

  test('maps a token answer of the wrong shape to a bad answer', async () => {
    const { reader } = sessionOf([Response.json({ token_type: 'bearer' })]);
    expect(await reader.get(call, '/x', new URLSearchParams(), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_aikido_bad_answer', operation: 'token.exchange' },
    });
  });
});
