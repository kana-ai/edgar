import { describe, expect, test } from 'bun:test';
import { ok, type Problem } from '@edgar/core';
import { readFile } from 'node:fs/promises';
import type { Usage } from '../../src/port/types';
import { testRoute } from '../fixtures/provider';
import { credentialStore } from '../../src/proxy/credentials';
import {
  inFlightLimit,
  proxyHandler,
  requestBodyLimit,
  serveOptions,
  type ProxyOptions,
  type ProxySession,
} from '../../src/proxy/server';

const fixture = (name: string): Promise<string> =>
  readFile(new URL(`../fixtures/streams/${name}`, import.meta.url), 'utf8');
const stream = await fixture('anthropic-messages.captured.sse');
const refused = await fixture('anthropic-401.captured.json');
const realKey = 'sentinel-real-credential';
const model = 'claude-haiku-5-5';
const open: ProxySession = {
  sessionId: 's1',
  model,
  ended: false,
  sessionCapMicroUsd: 1_000,
  runCapMicroUsd: null,
};
const sessions = new Map<string, ProxySession>([
  ['token-open', open],
  ['token-ended', { ...open, sessionId: 's2', ended: true }],
  ['token-spent', { ...open, sessionId: 's3', sessionCapMicroUsd: 10 }],
  ['token-unpriced', { ...open, sessionId: 's4', model: 'claude-unpriced-1' }],
]);
const complete: Usage = {
  model,
  inputTokens: 17,
  outputTokens: 4,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  complete: true,
};

/** What a test proxy saw. */
interface Seen {
  readonly handle: (request: Request) => Promise<Response>;
  readonly options: ProxyOptions;
  readonly calls: { readonly url: string; readonly headers: Headers; readonly body: string }[];
  readonly recorded: { readonly sessionId: string; readonly usage: Usage }[];
  readonly lost: string[];
  readonly refused: { readonly sessionId: string; readonly refusal: Problem }[];
}

/**
 * Builds a proxy over a fake upstream that records what it was sent.
 * @param answer The upstream reply.
 * @param overrides Options to replace.
 * @returns The handler and what it saw.
 */
function proxyWith(answer: () => Response, overrides: Partial<ProxyOptions> = {}): Seen {
  const seen: Omit<Seen, 'handle' | 'options'> = {
    calls: [],
    recorded: [],
    lost: [],
    refused: [],
  };
  const options: ProxyOptions = {
    routes: [testRoute('/anthropic', 'api.anthropic.com'), testRoute('/openai', 'api.openai.com')],
    sessionOf: (token) => sessions.get(token),
    spendOf: (session) => Promise.resolve({ session: session.sessionId === 's3' ? 10 : 0, run: 0 }),
    credentials: credentialStore(() => Promise.resolve(ok(realKey))),
    upstream: (url, init) => {
      seen.calls.push({
        url,
        headers: new Headers(init.headers),
        body: typeof init.body === 'string' ? init.body : '',
      });
      return Promise.resolve(answer());
    },
    priced: (name) => name === model,
    record: (session, _key, usage) => {
      seen.recorded.push({ sessionId: session.sessionId, usage });
      return Promise.resolve();
    },
    lost: (_key, reason) => {
      seen.lost.push(reason);
    },
    refused: (session, refusal) => {
      seen.refused.push({ sessionId: session.sessionId, refusal });
    },
    bodyLimit: 1_048_576,
    ...overrides,
  };
  return { ...seen, options, handle: proxyHandler(options) };
}

/**
 * Builds a client request to the proxy.
 * @param path The path.
 * @param token The session token sent as the API key.
 * @param body The request body.
 * @param method The method.
 * @param headers More headers to send.
 * @returns The request.
 */
function call(
  path: string,
  token = 'token-open',
  body = `{"model":"${model}"}`,
  method = 'POST',
  headers: Record<string, string> = {},
): Request {
  return new Request(`http://127.0.0.1:7001${path}?beta=true`, {
    method,
    headers: { 'x-api-key': token, 'anthropic-version': '2023-06-01', cookie: 'c=1', ...headers },
    ...(method === 'POST' ? { body } : {}),
  });
}

/**
 * Builds an upstream body from chunks, failing or hanging after them when asked.
 * @param chunks The chunks.
 * @param after What happens once they are sent.
 * @returns The response.
 */
function chunked(chunks: readonly string[], after: 'close' | 'fail' | 'hang'): Response {
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      if (after === 'close') controller.close();
      if (after === 'fail') controller.error(new Error('upstream reset'));
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

const sse = (): Response =>
  new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
const settle = (): Promise<void> => Bun.sleep(5);

describe('the model egress proxy', () => {
  test.each(['token-unknown', 'token-ended', ''])(
    'refuses token %p with 401 and sends nothing',
    async (token) => {
      const proxy = proxyWith(sse);
      expect((await proxy.handle(call('/anthropic/v1/messages', token))).status).toBe(401);
      expect(proxy.calls).toEqual([]);
    },
  );

  test('answers budget_stopped at the cap and sends nothing', async () => {
    const proxy = proxyWith(sse);
    const reply = await proxy.handle(call('/anthropic/v1/messages', 'token-spent'));
    expect(reply.status).toBe(402);
    expect(await reply.json()).toMatchObject({ type: 'error', error: { type: 'budget_stopped' } });
    expect(proxy.calls).toEqual([]);
  });

  test('refuses a declared body over the limit with 413 before reading it, and sends nothing', async () => {
    const proxy = proxyWith(sse);
    const tooLarge = String(requestBodyLimit + 1);
    const request = call('/anthropic/v1/messages', 'token-open', undefined, 'POST', {
      'content-length': tooLarge,
    });
    const reply = await proxy.handle(request);
    expect([reply.status, request.bodyUsed]).toEqual([413, false]);
    expect(await reply.json()).toMatchObject({
      error: { type: 'error_proxy_request_too_large', code: 'error_proxy_request_too_large' },
    });
    expect(proxy.calls).toEqual([]);
    expect(proxy.refused.map((seen) => [seen.sessionId, seen.refusal.code])).toEqual([
      ['s1', 'error_proxy_request_too_large'],
    ]);
  });

  test('reads a body declared at exactly the limit', async () => {
    const proxy = proxyWith(sse);
    const request = call('/anthropic/v1/messages', 'token-open', undefined, 'POST', {
      'content-length': String(requestBodyLimit),
    });
    expect((await proxy.handle(request)).status).toBe(200);
    expect(proxy.calls.length).toBe(1);
  });

  test('has the server cap request bodies at 32 MiB on loopback', () => {
    const settings = serveOptions(proxyWith(sse).options, 0);
    expect([settings.hostname, settings.maxRequestBodySize]).toEqual(['127.0.0.1', 33_554_432]);
  });

  test('keeps a quiet model stream open for the longest idle time Bun allows, not its 10-second default', () => {
    expect(serveOptions(proxyWith(sse).options, 0).idleTimeout).toBe(255);
  });

  test('replaces the client auth with the real credential for the exact host and records usage', async () => {
    const proxy = proxyWith(sse);
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    expect(await reply.text()).toBe(stream);
    await settle();
    expect(
      proxy.calls.map((sent) => [
        sent.url,
        sent.headers.get('x-api-key'),
        sent.headers.get('cookie'),
      ]),
    ).toEqual([['https://api.anthropic.com/v1/messages?beta=true', realKey, null]]);
    expect(proxy.recorded).toEqual([{ sessionId: 's1', usage: complete }]);
  });

  test('a token count is forwarded and records nothing', async () => {
    const proxy = proxyWith(() => Response.json({ input_tokens: 12 }));
    expect(await (await proxy.handle(call('/anthropic/v1/messages/count_tokens'))).json()).toEqual({
      input_tokens: 12,
    });
    await settle();
    expect([proxy.calls.length, proxy.recorded]).toEqual([1, []]);
  });

  test.each([
    ['/elsewhere/v1/messages', 'POST'],
    ['/anthropicx/v1', 'POST'],
    ['/anthropic/v1/models', 'POST'],
    ['/anthropic/v1/files', 'POST'],
    ['/anthropic/v1/messages', 'GET'],
    ['/anthropic/v1/messages', 'DELETE'],
  ])('refuses %p by %p, which is not allow-listed', async (path, method) => {
    const proxy = proxyWith(sse);
    expect((await proxy.handle(call(path, 'token-open', '{}', method))).status).toBe(404);
    expect(proxy.calls).toEqual([]);
  });

  /**
   * Builds a module server whose own tokens map to the open and the ended session: a model token is not one of them.
   * @param serve Answers a module request.
   * @returns The module server.
   */
  const moduleServer = (serve: NonNullable<ProxyOptions['modules']>['serve']) => ({
    sessionOf: (token: string) =>
      new Map([
        ['module-open', open],
        ['module-ended', { ...open, sessionId: 's2', ended: true }],
      ]).get(token),
    serve,
  });

  test("sends a GET under /modules/<module token>/ to the module server with the token's session and the path after it, and sends nothing upstream", async () => {
    const asked: { readonly path: string; readonly sessionId: string }[] = [];
    const modules = moduleServer((path, served) => {
      asked.push({ path, sessionId: served.sessionId });
      return Promise.resolve(new Response('v1.0.0\n'));
    });
    const proxy = proxyWith(sse, { modules });
    const reply = await proxy.handle(
      call('/modules/module-open/go/example.com/m/@v/list', '', '', 'GET'),
    );
    expect([reply.status, await reply.text(), asked, proxy.calls]).toEqual([
      200,
      'v1.0.0\n',
      [{ path: 'go/example.com/m/@v/list', sessionId: 's1' }],
      [],
    ]);
  });

  test.each([
    ['no token', '/modules/go/example.com/m/@v/list'],
    ['an unknown token', '/modules/token-unknown/go/example.com/m/@v/list'],
    ['a model token', '/modules/token-open/go/example.com/m/@v/list'],
    ['an ended session', '/modules/module-ended/go/example.com/m/@v/list'],
  ])(
    'refuses a module request with %s with 401, and asks the module server nothing',
    async (_name, path) => {
      const asked: string[] = [];
      const modules = moduleServer((served) => {
        asked.push(served);
        return Promise.resolve(new Response('served'));
      });
      const proxy = proxyWith(sse, { modules });
      const reply = await proxy.handle(call(path, 'token-open', '', 'GET'));
      expect([reply.status, asked]).toEqual([401, []]);
    },
  );

  test.each([
    ['a POST under /modules/', '/modules/module-open/go/example.com/m/@v/list', 'POST', true],
    [
      'a GET under /modules/ with no module server',
      '/modules/module-open/go/example.com/m/@v/list',
      'GET',
      false,
    ],
  ])('refuses %s as not allow-listed', async (_name, path, method, served) => {
    const modules = moduleServer(() => Promise.resolve(new Response('served')));
    const proxy = proxyWith(sse, served ? { modules } : {});
    expect((await proxy.handle(call(path, 'token-open', '{}', method))).status).toBe(404);
  });

  test('refuses a WebSocket upgrade at once', async () => {
    const proxy = proxyWith(sse);
    const upgrade = new Request('http://127.0.0.1:7001/anthropic/v1/messages', {
      headers: { upgrade: 'websocket', connection: 'Upgrade', 'x-api-key': 'token-open' },
    });
    expect((await proxy.handle(upgrade)).status).toBe(404);
  });

  test.each([
    ['another model', 'token-open', '{"model":"claude-opus-5-5"}'],
    ['no model', 'token-open', '{}'],
    ['a body that is not JSON', 'token-open', 'nope'],
    ['an unpriced session model', 'token-unpriced', '{"model":"claude-unpriced-1"}'],
  ])('refuses %s with 400 and sends nothing', async (_name, token, body) => {
    const proxy = proxyWith(sse);
    const reply = await proxy.handle(call('/anthropic/v1/messages', token, body));
    expect([reply.status, proxy.calls]).toEqual([400, []]);
  });

  test('passes a captured upstream refusal through and records it incomplete with the session model', async () => {
    const proxy = proxyWith(() => new Response(refused, { status: 401 }));
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    expect([reply.status, await reply.text()]).toEqual([401, refused]);
    await settle();
    expect(proxy.recorded.map((entry) => [entry.usage.model, entry.usage.complete])).toEqual([
      [model, false],
    ]);
  });

  test('tells why the provider refused a call, with no key in it, and nothing of an answered call', async () => {
    const leaked = `{"error":{"message":"role: bad value, sk-ant-${'a'.repeat(24)}"}}`;
    const proxy = proxyWith(() => new Response(leaked, { status: 400 }));
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    expect([reply.status, await reply.text()]).toEqual([400, leaked]);
    expect(proxy.refused).toMatchObject([
      { sessionId: 's1', refusal: { code: 'error_proxy_upstream_refused' } },
    ]);
    const told = proxy.refused[0]?.refusal.message ?? '';
    expect([told.includes('status 400'), told.includes('role: bad value')]).toEqual([true, true]);
    expect(told).not.toContain('sk-ant-a');
    const answered = proxyWith(sse);
    await (await answered.handle(call('/anthropic/v1/messages'))).text();
    expect(answered.refused).toEqual([]);
  });

  test('relays an error body that cannot be read as an empty one, and still tells of it', async () => {
    const proxy = proxyWith(() => {
      const broken = chunked(['{"err'], 'fail');
      return new Response(broken.body, { status: 500 });
    });
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    expect([reply.status, await reply.text()]).toEqual([500, '']);
    expect(proxy.refused[0]?.refusal.message).toContain('no reason given');
  });

  test('refuses a redirect', async () => {
    const proxy = proxyWith(
      () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }),
    );
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    expect([reply.status, proxy.recorded]).toEqual([502, []]);
  });

  test('records the usage seen so far, incomplete, when the client cancels', async () => {
    const start = stream.slice(0, stream.indexOf('event: message_delta'));
    const proxy = proxyWith(() => chunked([start], 'hang'));
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    const reader = reply.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    await settle();
    expect(proxy.recorded).toEqual([
      { sessionId: 's1', usage: { ...complete, outputTokens: 4, complete: false } },
    ]);
  });

  test('records the usage complete when the client hangs up after the final usage event, as Codex does', async () => {
    const counted = stream.slice(0, stream.indexOf('event: message_stop'));
    const proxy = proxyWith(() => chunked([counted], 'hang'));
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    const reader = reply.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    await settle();
    expect(proxy.recorded).toEqual([{ sessionId: 's1', usage: complete }]);
  });

  test('records the usage incomplete when the upstream fails after the final usage event', async () => {
    const counted = new TextEncoder().encode(
      stream.slice(0, stream.indexOf('event: message_stop')),
    );
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        pulls += 1;
        if (pulls === 1) controller.enqueue(counted);
        else controller.error(new Error('upstream reset'));
      },
    });
    const proxy = proxyWith(
      () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    expect(
      await reply.text().then(
        () => 'read',
        () => 'failed',
      ),
    ).toBe('failed');
    await settle();
    expect(proxy.recorded).toEqual([{ sessionId: 's1', usage: { ...complete, complete: false } }]);
  });

  test('records the usage, incomplete, when the upstream fails mid-stream', async () => {
    const proxy = proxyWith(() =>
      chunked([stream.slice(0, stream.indexOf('event: message_stop'))], 'fail'),
    );
    const reply = await proxy.handle(call('/anthropic/v1/messages'));
    expect(
      await reply.text().then(
        () => 'read',
        () => 'failed',
      ),
    ).toBe('failed');
    await settle();
    expect(proxy.recorded.map((entry) => entry.usage.complete)).toEqual([false]);
  });

  test('marks usage incomplete when a body is longer than the limit, and still relays all of it', async () => {
    const long = JSON.stringify({
      type: 'message',
      model,
      usage: { input_tokens: 3, output_tokens: 2 },
      pad: 'x'.repeat(200),
    });
    const proxy = proxyWith(() => new Response(long), { bodyLimit: 100 });
    expect(await (await proxy.handle(call('/anthropic/v1/messages'))).text()).toBe(long);
    await settle();
    expect(proxy.recorded.map((entry) => entry.usage.complete)).toEqual([false]);
  });

  test('keeps a stream longer than the limit complete when each usage line fits', async () => {
    const padded = stream.replace(
      'event: ping',
      `event: ping\ndata: ${'x'.repeat(200)}\n\nevent: ping`,
    );
    const proxy = proxyWith(() => new Response(padded), { bodyLimit: 600 });
    await (await proxy.handle(call('/anthropic/v1/messages'))).text();
    await settle();
    expect(proxy.recorded.map((entry) => entry.usage)).toEqual([complete]);
  });

  test('a failed record never reaches the client', async () => {
    const proxy = proxyWith(sse, { record: () => Promise.reject(new Error('database down')) });
    expect(await (await proxy.handle(call('/anthropic/v1/messages'))).text()).toBe(stream);
    await settle();
    expect(proxy.lost).toEqual(['database down']);
  });

  test('holds at most the in-flight limit per session', async () => {
    const proxy = proxyWith(() => chunked([], 'hang'));
    const replies = await Promise.all(
      Array.from({ length: inFlightLimit + 1 }, () => proxy.handle(call('/anthropic/v1/messages'))),
    );
    expect(replies.map((reply) => reply.status).toSorted((a, b) => a - b)).toEqual([
      ...Array.from({ length: inFlightLimit }, () => 200),
      429,
    ]);
    await Promise.all(replies.map((reply) => reply.body?.cancel() ?? Promise.resolve()));
    expect((await proxy.handle(call('/anthropic/v1/messages'))).status).toBe(200);
  });
});
