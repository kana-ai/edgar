import { describe, expect, test } from 'bun:test';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import {
  defineExtension,
  err,
  microUsd,
  ok,
  problem,
  runId as runIdSchema,
  sessionId as sessionIdSchema,
  type Problem,
  type Result,
} from '@edgar/core';
import { proxyHandler, type ProxyOptions, type Usage } from '@edgar/runtime';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { errors } from '../../src/error';
import {
  startModelProxy,
  providerEnvironment,
  type ProxyDependencies,
} from '../../src/sessions/proxy';

const message = await readFile(new URL('../fixtures/message.json', import.meta.url), 'utf8');
const model = 'claude-haiku-5-5';
const runId = runIdSchema.parse('0b9f3c1e-7a4d-4c2b-9e8f-1a2b3c4d5e6f');
const sessionId = sessionIdSchema.parse('5f0e2d1c-3b4a-4968-8776-655443322110');
const realKey = 'sentinel-anthropic-credential';

/** What a test proxy saw. */
interface Seen {
  readonly options: ProxyOptions[];
  readonly ports: number[];
  readonly recorded: { readonly requestKey: string; readonly usage: Usage }[];
  readonly lines: string[];
  spend: Result<number, Problem>;
}

/**
 * Starts the worker proxy on a fake server that keeps its options.
 * @param overrides Dependencies to replace.
 * @returns The proxy and what it saw.
 */
function started(overrides: Partial<ProxyDependencies> = {}): {
  readonly proxy: ReturnType<typeof startModelProxy>;
  readonly seen: Seen;
} {
  const seen: Seen = { options: [], ports: [], recorded: [], lines: [], spend: ok(500) };
  const proxy = startModelProxy({
    environment: { ANTHROPIC_API_KEY: realKey },
    providers: [anthropic, openai],
    spendOf: () => Promise.resolve(seen.spend),
    upstream: () => Promise.resolve(new Response(message, { status: 200 })),
    priced: (name) => name === model,
    logger: {
      log: (level, text, fields) => {
        seen.lines.push(JSON.stringify({ level, text, ...fields }));
      },
    },
    serve: (options, port) => {
      seen.options.push(options);
      seen.ports.push(port);
      return { port: 7001, stop: () => Promise.resolve() };
    },
    port: 0,
    ...overrides,
  });
  return { proxy, seen };
}

/**
 * Registers the test session.
 * @param proxy The proxy.
 * @param seen Where recorded usage goes.
 * @returns The session token.
 */
async function registered(proxy: ReturnType<typeof startModelProxy>, seen: Seen): Promise<string> {
  const token = await proxy.register({
    runId,
    sessionId,
    model,
    capMicroUsd: microUsd.parse(100),
    record: (requestKey, usage) => {
      seen.recorded.push({ requestKey, usage });
      return Promise.resolve(ok({ spent: microUsd.parse(600) }));
    },
  });
  if (!token.ok) throw new Error(token.error.code);
  return token.value;
}

/**
 * Sends one model call through the proxy's handler.
 * @param seen What the proxy saw.
 * @param token The session token.
 * @returns The reply.
 */
async function send(seen: Seen, token: string): Promise<Response> {
  const options = seen.options[0];
  if (options === undefined) throw new Error('the proxy was not served');
  const reply = await proxyHandler(options)(
    new Request('http://127.0.0.1:7001/anthropic/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': token, 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 1 }),
    }),
  );
  await reply.text();
  await Bun.sleep(0);
  return reply;
}

describe('startModelProxy', () => {
  test('logs each refused body by its code, its reason and its session, never the token', async () => {
    const { proxy, seen } = started();
    const token = await registered(proxy, seen);
    const options = seen.options[0];
    if (options === undefined) throw new Error('the proxy was not served');
    const reply = await proxyHandler(options)(
      new Request('http://127.0.0.1:7001/anthropic/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': token, 'content-type': 'application/json' },
        body: JSON.stringify({ model, max_tokens: 1, mcp_servers: [{ url: 'https://x.test' }] }),
      }),
    );
    expect(reply.status).toBe(400);
    const Line = z.looseObject({
      text: z.string(),
      code: z.string().optional(),
      reason: z.string().optional(),
    });
    const refused = seen.lines
      .map((line) => Line.parse(JSON.parse(line)))
      .find((entry) => entry.text === 'proxy refused');
    expect(refused).toMatchObject({ level: 'warn', session: sessionId });
    expect(refused?.code).toMatch(/^error_/);
    expect(refused?.reason?.length ?? 0).toBeGreaterThan(0);
    expect(seen.lines.join('\n')).not.toContain(token);
  });

  test('serves one proxy on the given port with a route per vendor', () => {
    const { seen } = started();
    expect(seen.ports).toEqual([0]);
    expect(seen.options[0]?.routes.map((route) => [route.prefix, route.host])).toEqual([
      ['/anthropic', 'api.anthropic.com'],
      ['/openai', 'api.openai.com'],
    ]);
  });

  test("answers a session's module request under its own module token only, never its model token, and refuses it once the session is revoked", async () => {
    const asked: string[] = [];
    const modules = (path: string, call: { readonly sessionId: string }) => {
      asked.push(`${call.sessionId} ${path}`);
      return Promise.resolve(new Response('v1.0.0\n'));
    };
    const { proxy, seen } = started({ modules });
    const token = await registered(proxy, seen);
    const moduleToken = proxy.moduleTokenOf(sessionId) ?? '';
    const options = seen.options[0];
    if (options === undefined) throw new Error('the proxy was not served');
    const ask = async (key: string) =>
      (
        await proxyHandler(options)(
          new Request(`http://127.0.0.1:7001/modules/${key}/go/example.com/m/@v/list`),
        )
      ).status;
    const served = await ask(moduleToken);
    const byModelToken = await ask(token);
    const secret = proxy.secrets().includes(moduleToken);
    proxy.revoke(token);
    const revoked = await ask(moduleToken);
    expect([
      moduleToken.length,
      moduleToken === token,
      served,
      byModelToken,
      secret,
      revoked,
      asked,
    ]).toEqual([43, false, 200, 401, true, 401, [`${sessionId} go/example.com/m/@v/list`]]);
    expect(proxy.moduleTokenOf(sessionId)).toBeUndefined();
  });

  test('gives each provider a loopback base URL that holds no token', async () => {
    const { proxy, seen } = started();
    const token = await registered(proxy, seen);
    expect(proxy.baseUrl(anthropic)).toBe('http://127.0.0.1:7001/anthropic');
    expect(proxy.baseUrl(openai)).toBe('http://127.0.0.1:7001/openai/v1');
    expect(proxy.baseUrl(anthropic) + proxy.baseUrl(openai)).not.toContain(token);
  });

  test('issues a 256-bit token per session, found by session id until revoked', async () => {
    const { proxy, seen } = started();
    const token = await registered(proxy, seen);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(proxy.tokenOf(sessionId)).toBe(token);
    expect(seen.options[0]?.sessionOf(token)?.sessionId).toBe(sessionId);
    proxy.revoke(token);
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
    expect(seen.options[0]?.sessionOf(token)).toBeUndefined();
  });

  test('records the usage of a call through the request it was opened for', async () => {
    const { proxy, seen } = started();
    const token = await registered(proxy, seen);
    expect((await send(seen, token)).status).toBe(200);
    expect(seen.recorded.map((entry) => entry.usage)).toEqual([
      {
        model,
        inputTokens: 2,
        outputTokens: 1,
        cacheReadTokens: 18050,
        cacheWriteTokens: 151,
        complete: true,
      },
    ]);
    expect(seen.recorded[0]?.requestKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('refuses a revoked token', async () => {
    const { proxy, seen } = started();
    const token = await registered(proxy, seen);
    proxy.revoke(token);
    expect((await send(seen, token)).status).toBe(401);
  });

  test('measures a session against its cap from the run spend when it opened', async () => {
    const { proxy, seen } = started();
    const token = await registered(proxy, seen);
    seen.spend = ok(599);
    expect((await send(seen, token)).status).toBe(200);
    seen.spend = ok(600);
    expect((await send(seen, token)).status).toBe(402);
  });

  test('stops a session whose run spend cannot be read', async () => {
    const { proxy, seen } = started();
    const token = await registered(proxy, seen);
    seen.spend = err(problem(errors, 'error_run_not_found', { run: runId }));
    expect((await send(seen, token)).status).toBe(402);
  });

  test('refuses to register a session whose run spend cannot be read', async () => {
    const { proxy, seen } = started();
    seen.spend = err(problem(errors, 'error_run_not_found', { run: runId }));
    const token = await proxy.register({
      runId,
      sessionId,
      model,
      capMicroUsd: microUsd.parse(100),
      record: () => Promise.resolve(ok({ spent: microUsd.parse(0) })),
    });
    expect(token.ok ? undefined : token.error.code).toBe('error_run_not_found');
    expect(proxy.tokenOf(sessionId)).toBeUndefined();
  });

  test('logs a usage the run would not record by code, never the token', async () => {
    const { proxy, seen } = started();
    const token = await proxy.register({
      runId,
      sessionId,
      model,
      capMicroUsd: microUsd.parse(100),
      record: () => Promise.resolve(err(problem(errors, 'error_run_not_found', { run: runId }))),
    });
    if (!token.ok) throw new Error(token.error.code);
    await send(seen, token.value);
    expect(seen.lines.join('\n')).toContain('error_run_not_found');
    expect(seen.lines.join('\n')).not.toContain(token.value);
  });

  test('lists the configured credentials as the secrets to redact', () => {
    expect(started().proxy.secrets()).toEqual([realKey]);
  });

  test('lists every workspace subscription token once among the secrets to redact', () => {
    const { proxy } = started({
      environment: {
        CLAUDE_CODE_OAUTH_TOKEN: 'sentinel-token-1',
        CLAUDE_CODE_OAUTH_TOKENS: 'sentinel-token-2, sentinel-token-1\nsentinel-token-3,',
        ANTHROPIC_API_KEY: realKey,
      },
    });
    expect(proxy.secrets()).toEqual([
      'sentinel-token-1',
      'sentinel-token-2',
      'sentinel-token-3',
      realKey,
    ]);
  });

  test('sends on the workspace subscription tokens before the API key, and skips limited ones on later calls', async () => {
    const sent: string[] = [];
    const { proxy, seen } = started({
      environment: {
        CLAUDE_CODE_OAUTH_TOKENS: 'sentinel-token-1,sentinel-token-2',
        ANTHROPIC_API_KEY: realKey,
      },
      upstream: (_url, init) => {
        const headers = new Headers(init.headers);
        sent.push(headers.get('authorization') ?? `key ${headers.get('x-api-key') ?? ''}`);
        const limited = headers.get('x-api-key') === null;
        return Promise.resolve(new Response(message, { status: limited ? 429 : 200 }));
      },
    });
    const token = await registered(proxy, seen);
    const first = await send(seen, token);
    const second = await send(seen, token);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(sent).toEqual([
      'Bearer sentinel-token-1',
      'Bearer sentinel-token-2',
      `key ${realKey}`,
      `key ${realKey}`,
    ]);
  });
});

const runtime = defineExtension({
  name: 'runtime',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({
    ANTHROPIC_API_KEY: z.string().optional(),
    CLAUDE_CODE_OAUTH_TOKENS: z.string().optional(),
  }),
});

describe('providerEnvironment', () => {
  test("reads a provider's key under the name a mount maps it to", () => {
    const mount = runtime({}, { id: 'claude', environment: { ANTHROPIC_API_KEY: 'TEAM_KEY' } });
    expect(
      providerEnvironment([mount], { TEAM_KEY: 'mapped', ANTHROPIC_API_KEY: 'plain' }, [
        anthropic,
        openai,
      ]),
    ).toMatchObject({ ANTHROPIC_API_KEY: 'mapped' });
  });

  test('reads the subscription token list under the name a mount maps it to', () => {
    const mount = runtime(
      {},
      { id: 'claude', environment: { CLAUDE_CODE_OAUTH_TOKENS: 'TEAM_TOKENS' } },
    );
    expect(
      providerEnvironment([mount], { TEAM_TOKENS: 'mapped' }, [anthropic, openai]),
    ).toMatchObject({
      CLAUDE_CODE_OAUTH_TOKENS: 'mapped',
    });
  });

  test('reads a key no mount declares under its own name', () => {
    expect(providerEnvironment([], { OPENAI_API_KEY: 'plain' }, [anthropic, openai])).toMatchObject(
      {
        OPENAI_API_KEY: 'plain',
      },
    );
  });
});
