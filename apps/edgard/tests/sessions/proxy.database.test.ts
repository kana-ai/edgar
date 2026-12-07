import { afterAll, describe, expect, test } from 'bun:test';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import { microUsd, ok, runId as runIdSchema, sessionId as sessionIdSchema } from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { proxyHandler, sealingKey, type ProxyOptions } from '@edgar/runtime';
import { readFile } from 'node:fs/promises';
import { startModelProxy } from '../../src/sessions/proxy';

const fresh = await freshDatabase();

afterAll(fresh.drop);

const message = await readFile(new URL('../fixtures/message.json', import.meta.url), 'utf8');
const model = 'claude-haiku-5-5';
const realKey = 'sentinel-anthropic-credential';

describe('startModelProxy with member credentials', () => {
  test('a limited workspace subscription token rests across the calls of a member session', async () => {
    const key = sealingKey(Buffer.alloc(32, 9).toString('base64'));
    if (!key.ok) throw new Error(key.error.code);
    const served: ProxyOptions[] = [];
    const sent: string[] = [];
    const proxy = startModelProxy({
      members: {
        database: fresh.database,
        key: key.value,
        seen: new Set(),
      },
      environment: { CLAUDE_CODE_OAUTH_TOKENS: 'sentinel-token-1', ANTHROPIC_API_KEY: realKey },
      providers: [anthropic, openai],
      spendOf: () => Promise.resolve(ok(0)),
      upstream: (_url, init) => {
        const headers = new Headers(init.headers);
        const bearer = headers.get('authorization');
        sent.push(bearer ?? 'api key');
        return Promise.resolve(new Response(message, { status: bearer === null ? 200 : 429 }));
      },
      priced: (name) => name === model,
      logger: { log: () => undefined },
      serve: (options) => {
        served.push(options);
        return { port: 7001, stop: () => Promise.resolve() };
      },
      port: 0,
    });
    const sessionId = sessionIdSchema.parse(crypto.randomUUID());
    const token = await proxy.register({
      runId: runIdSchema.parse(crypto.randomUUID()),
      sessionId,
      model,
      capMicroUsd: microUsd.parse(1_000_000),
      record: () => Promise.resolve(ok({ spent: microUsd.parse(0) })),
    });
    const options = served[0];
    if (!token.ok || options === undefined) throw new Error('the proxy did not start');
    const call = () =>
      proxyHandler(options)(
        new Request('http://127.0.0.1:7001/anthropic/v1/messages', {
          method: 'POST',
          headers: { 'x-api-key': token.value, 'content-type': 'application/json' },
          body: JSON.stringify({ model, max_tokens: 1 }),
        }),
      ).then((reply) => reply.text());
    await call();
    await call();
    expect(sent).toEqual(['Bearer sentinel-token-1', 'api key', 'api key']);
    expect(proxy.secrets()).toEqual([
      'sentinel-token-1',
      realKey,
      proxy.moduleTokenOf(sessionId) ?? '',
    ]);
  });
});
