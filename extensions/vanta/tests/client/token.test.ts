import { describe, expect, test } from 'bun:test';
import { Secret, type Fetcher } from '@edgar/core';
import { readScope, session, writeScope } from '../../src/client/token';

const signal = new AbortController().signal;
const secret = 'vcs_secret_never_logged';
const call = { operation: 'tests.list', target: undefined };
const write = { operation: 'tests.deactivate', target: 'github-repo-access-reviewed' };

/** Vanta's documented token answer, with a fake token and, when given, the scope it grants. */
const granted = (token: string, scope?: string) =>
  Response.json({
    access_token: token,
    expires_in: 3600,
    token_type: 'Bearer',
    ...(scope === undefined ? {} : { scope }),
  });

const deactivate = '/v1/tests/github-repo-access-reviewed/entities/repo-1/deactivate';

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
 * @param write Whether the mount closes findings in Vanta.
 * @returns The session, what the fetcher received, and the clock.
 */
function sessionOf(answers: readonly Response[], write = false) {
  const fake = replay(answers);
  const clock = { now: Date.parse('2026-11-28T10:00:00Z') };
  const reader = session({
    fetch: fake.fetch,
    clientId: 'vci_client',
    clientSecret: new Secret(secret),
    base: 'https://api.vanta.com',
    now: () => clock.now,
    write,
  });
  return { reader, fake, clock };
}

describe('session', () => {
  test('asks for a read-only token with a JSON body, then reads with the bearer token', async () => {
    const { reader, fake } = sessionOf([granted('vat_one'), Response.json({})]);
    const result = await reader.get(
      call,
      '/v1/tests',
      new URLSearchParams({ pageSize: '100' }),
      signal,
    );
    expect(result.ok).toBe(true);
    expect(fake.sent[0]?.url).toBe('https://api.vanta.com/oauth/token');
    expect(fake.sent[0]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(fake.sent[0]?.body))).toEqual({
      client_id: 'vci_client',
      client_secret: secret,
      scope: readScope,
      grant_type: 'client_credentials',
    });
    expect(readScope).toBe('vanta-api.all:read');
    expect(fake.sent[1]?.url).toBe('https://api.vanta.com/v1/tests?pageSize=100');
    expect(fake.sent[1]?.headers.get('authorization')).toBe('Bearer vat_one');
  });

  test('keeps the token until a minute before it expires', async () => {
    const { reader, fake, clock } = sessionOf([
      granted('vat_one'),
      Response.json({}),
      Response.json({}),
      granted('vat_two'),
      Response.json({}),
    ]);
    await reader.get(call, '/v1/tests', new URLSearchParams(), signal);
    clock.now += 3_500_000;
    await reader.get(call, '/v1/tests', new URLSearchParams(), signal);
    clock.now += 50_000;
    await reader.get(call, '/v1/tests', new URLSearchParams(), signal);
    expect(
      fake.sent.map((sent) =>
        sent.url.endsWith('/oauth/token') ? 'token' : sent.headers.get('authorization'),
      ),
    ).toEqual(['token', 'Bearer vat_one', 'Bearer vat_one', 'token', 'Bearer vat_two']);
  });

  test('drops a token Vanta refuses, so the next read asks for a new one', async () => {
    const { reader, fake } = sessionOf([
      granted('vat_one'),
      new Response('{}', { status: 401 }),
      granted('vat_two'),
      Response.json({}),
    ]);
    const refused = await reader.get(call, '/v1/tests', new URLSearchParams(), signal);
    const again = await reader.get(call, '/v1/tests', new URLSearchParams(), signal);
    expect(refused).toMatchObject({ ok: false, error: { code: 'error_vanta_unauthenticated' } });
    expect(again.ok).toBe(true);
    expect(fake.sent[3]?.headers.get('authorization')).toBe('Bearer vat_two');
  });

  test('maps the documented refusal of a bad secret, without the secret in it', async () => {
    const refusal = Response.json(
      { error: 'invalid_client', error_description: 'Client authentication failed' },
      { status: 401 },
    );
    const { reader } = sessionOf([refusal]);
    const result = await reader.get(call, '/v1/tests', new URLSearchParams(), signal);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'error_vanta_unauthenticated',
        vendorCode: 'invalid_client',
        operation: 'token.exchange',
        retry: 'permanent',
      },
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  test('maps the documented redirect from the token endpoint to a refusal, never followed', async () => {
    const moved = new Response(null, {
      status: 308,
      headers: { location: 'https://example.com/' },
    });
    const { reader } = sessionOf([moved]);
    expect(await reader.get(call, '/v1/tests', new URLSearchParams(), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_redirected', operation: 'token.exchange' },
    });
  });

  test('asks for read and write when the mount closes findings, then posts JSON with the bearer token', async () => {
    const both = `${readScope} ${writeScope}`;
    const { reader, fake } = sessionOf(
      [granted('vat_one', both), new Response(null, { status: 202 })],
      true,
    );
    const body = { deactivateReason: 'Accepted for now.' };
    const result = await reader.post(write, deactivate, body, signal);
    expect(result.ok).toBe(true);
    expect(JSON.parse(String(fake.sent[0]?.body))).toMatchObject({ scope: both });
    expect(fake.sent[1]?.url).toBe(`https://api.vanta.com${deactivate}`);
    expect(fake.sent[1]?.headers.get('authorization')).toBe('Bearer vat_one');
    expect(fake.sent[1]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(fake.sent[1]?.body))).toEqual(body);
  });

  test('reads alone when Vanta refuses the write scope, and refuses a write without sending it', async () => {
    const refused = Response.json({ error: 'invalid_scope' }, { status: 400 });
    const { reader, fake } = sessionOf([refused, granted('vat_read'), Response.json({})], true);
    const read = await reader.get(call, '/v1/tests', new URLSearchParams(), signal);
    const wrote = await reader.post(write, deactivate, {}, signal);
    expect(read.ok).toBe(true);
    expect(wrote).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_write_refused', retry: 'permanent', progress: 'not_sent' },
    });
    expect(fake.sent.map((sent) => sent.url.endsWith('/oauth/token'))).toEqual([true, true, false]);
    expect(JSON.parse(String(fake.sent[1]?.body))).toMatchObject({ scope: readScope });
  });

  test('takes a token whose granted scope leaves write out as read only', async () => {
    const { reader, fake } = sessionOf([granted('vat_one', readScope)], true);
    expect(await reader.post(write, deactivate, {}, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_write_refused', progress: 'not_sent' },
    });
    expect(fake.sent).toHaveLength(1);
  });

  test('maps a write Vanta forbids to the write refusal', async () => {
    const { reader } = sessionOf([granted('vat_one'), Response.json({}, { status: 403 })], true);
    expect(await reader.post(write, deactivate, {}, signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_write_refused', retry: 'permanent', progress: 'refused' },
    });
  });

  test('maps a token answer of the wrong shape to a bad answer', async () => {
    const { reader } = sessionOf([Response.json({ token_type: 'Bearer' })]);
    expect(await reader.get(call, '/v1/tests', new URLSearchParams(), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_vanta_bad_answer', operation: 'token.exchange' },
    });
  });
});
