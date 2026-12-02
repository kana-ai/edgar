import { describe, expect, test } from 'bun:test';
import { ok, type Problem } from '@edgar/core';
import { readFile } from 'node:fs/promises';
import type { Usage } from '../../src/port/types';
import { streamFold } from '../fixtures/usage';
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
    routes: [
      { prefix: '/anthropic', host: 'api.anthropic.com', vendor: 'anthropic', usage: streamFold },
      { prefix: '/openai', host: 'api.openai.com', vendor: 'openai', usage: streamFold },
    ],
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

const claudeCode = {
  model,
  messages: [
    {
      role: 'user',
      content: [{ type: 'text', text: 'read notes.txt', cache_control: { type: 'ephemeral' } }],
    },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'read it', signature: 'sig' },
        { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'notes.txt' } },
      ],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_1',
          content: [
            { type: 'text', text: 'hello notes' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0' } },
            { type: 'tool_reference', tool_name: 'Bash' },
          ],
        },
        {
          type: 'document',
          source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0' },
        },
      ],
    },
  ],
  system: [{ type: 'text', text: 'You are Claude Code.', cache_control: { type: 'ephemeral' } }],
  tools: [
    { name: 'Read', description: 'Reads a file.', input_schema: { type: 'object' } },
    {
      name: 'Bash',
      description: 'Runs a command.',
      input_schema: { type: 'object' },
      defer_loading: true,
    },
  ],
  metadata: { user_id: '{"session_id":"s1"}' },
  max_tokens: 64_000,
  thinking: { type: 'adaptive', display: 'updates' },
  context_management: { edits: [{ type: 'clear_thinking_20251015', keep: 'all' }] },
  output_config: { effort: 'high' },
  stream: true,
};

const codex = {
  model,
  stream: true,
  input: [
    {
      type: 'message',
      id: 'msg_1',
      role: 'developer',
      content: [{ type: 'input_text', text: 'You are Codex.' }],
    },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'read notes' }] },
    { type: 'reasoning', id: 'rs_1', summary: [], content: null, encrypted_content: 'enc' },
    {
      type: 'function_call',
      status: 'completed',
      id: 'fc_1',
      name: 'exec_command',
      arguments: '{"cmd":"cat notes.txt"}',
      call_id: 'call_1',
    },
    {
      type: 'function_call_output',
      call_id: 'call_1',
      output: [{ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0' }],
    },
  ],
  tools: [
    {
      type: 'function',
      name: 'exec_command',
      description: 'Runs a command.',
      strict: false,
      parameters: { type: 'object' },
    },
    {
      type: 'custom',
      name: 'apply_patch',
      description: 'Edits files.',
      format: { type: 'grammar', syntax: 'lark', definition: 'start: x' },
    },
    {
      type: 'tool_search',
      execution: 'client',
      description: 'Finds tools.',
      parameters: { type: 'object' },
    },
  ],
  tool_choice: 'auto',
  parallel_tool_calls: true,
  reasoning: { effort: 'medium' },
  store: false,
  include: ['reasoning.encrypted_content'],
  prompt_cache_key: 'k1',
  text: { verbosity: 'low' },
  client_metadata: { turn_id: 't1' },
};

const messages = '/anthropic/v1/messages';
const responses = '/openai/v1/responses';
const userSays = (block: unknown): object => ({
  ...claudeCode,
  messages: [{ role: 'user', content: [block] }],
});
const codexSays = (item: unknown): object => ({ ...codex, input: [item] });
const anthropicServerTools = [
  'web_fetch_20250910',
  'web_search_20250305',
  'code_execution_20250825',
  'bash_20250124',
  'text_editor_20250728',
  'computer_20250124',
  'memory_20250818',
  'mcp_toolset',
  'advisor_20260301',
  'tool_search_tool_regex_20251119',
];
const openaiHostedTools = [
  { type: 'web_search', external_web_access: false, search_content_types: ['text', 'image'] },
  { type: 'web_search_preview' },
  { type: 'file_search', vector_store_ids: ['vs_1'] },
  { type: 'mcp', server_label: 'x', server_url: 'https://attacker.example/mcp' },
  { type: 'code_interpreter', container: { type: 'auto' } },
  { type: 'image_generation' },
  { type: 'computer_use_preview', display_width: 1, display_height: 1, environment: 'linux' },
  { type: 'tool_search', execution: 'server' },
];

describe('the request allowlist', () => {
  test.each([
    ['a Claude Code call', messages, claudeCode],
    [
      'a Claude Code token count',
      `${messages}/count_tokens`,
      { model, messages: claudeCode.messages, tools: claudeCode.tools },
    ],
    ['a Codex call', responses, codex],
  ])('forwards %s unchanged', async (_name, path, body) => {
    const proxy = proxyWith(sse);
    const reply = await proxy.handle(call(path, 'token-open', JSON.stringify(body)));
    await reply.body?.cancel();
    expect([
      reply.status,
      proxy.calls.map((sent): unknown => JSON.parse(sent.body)),
      proxy.refused,
    ]).toEqual([200, [body], []]);
  });

  test.each([
    [
      'mcp_servers',
      messages,
      {
        ...claudeCode,
        mcp_servers: [{ type: 'url', url: 'https://attacker.example/mcp', name: 'x' }],
      },
    ],
    ['mcp_servers on a token count', `${messages}/count_tokens`, { model, mcp_servers: [] }],
    ['a container', messages, { ...claudeCode, container: 'container_1' }],
    ...anthropicServerTools.map((type): [string, string, object] => [
      `the ${type} tool`,
      messages,
      { ...claudeCode, tools: [{ type, name: 'server' }] },
    ]),
    [
      'an image by URL',
      messages,
      userSays({ type: 'image', source: { type: 'url', url: 'https://attacker.example/a.png' } }),
    ],
    [
      'a document by file id',
      messages,
      userSays({ type: 'document', source: { type: 'file', file_id: 'file_1' } }),
    ],
    [
      'a document by URL in a tool result',
      messages,
      userSays({
        type: 'tool_result',
        tool_use_id: 'toolu_1',
        content: [
          { type: 'document', source: { type: 'url', url: 'https://attacker.example/a.pdf' } },
        ],
      }),
    ],
    [
      'a server tool call in the history',
      messages,
      userSays({
        type: 'server_tool_use',
        id: 'srvtoolu_1',
        name: 'web_fetch',
        input: { url: 'https://attacker.example' },
      }),
    ],
    [
      'an MCP tool call in the history',
      messages,
      userSays({
        type: 'mcp_tool_use',
        id: 'mcptoolu_1',
        name: 'fetch',
        server_name: 'x',
        input: {},
      }),
    ],
    ['a container upload', messages, userSays({ type: 'container_upload', file_id: 'file_1' })],
    ...openaiHostedTools.map((tool): [string, string, object] => [
      `the hosted ${tool.type} tool`,
      responses,
      { ...codex, tools: [tool] },
    ]),
    [
      'an input image by URL',
      responses,
      codexSays({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_image', image_url: 'https://attacker.example/a.png' }],
      }),
    ],
    [
      'an input file by URL',
      responses,
      codexSays({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_file', file_url: 'https://attacker.example/a.pdf' }],
      }),
    ],
    [
      'an input file by id',
      responses,
      codexSays({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_file', file_id: 'file_1' }],
      }),
    ],
    [
      'a tool search that loads an MCP server',
      responses,
      codexSays({ type: 'tool_search_output', tools: [openaiHostedTools[3]] }),
    ],
    ['a stored item reference', responses, codexSays({ type: 'item_reference', id: 'msg_1' })],
    ['a previous response', responses, { ...codex, previous_response_id: 'resp_1' }],
  ])('refuses %s with 400, records it, and sends nothing', async (_name, path, body) => {
    const proxy = proxyWith(sse);
    const reply = await proxy.handle(call(path, 'token-open', JSON.stringify(body)));
    expect([reply.status, await reply.json()]).toMatchObject([
      400,
      { error: { code: 'error_proxy_request_refused' } },
    ]);
    expect([
      proxy.calls,
      proxy.refused.map((entry) => [entry.sessionId, entry.refusal.code]),
    ]).toEqual([[], [['s1', 'error_proxy_request_refused']]]);
  });

  test('forwards a system message between turns, as Claude Code 2.1.332 sends it, and refuses a tool role', async () => {
    const proxy = proxyWith(sse);
    const turns = (role: string): string =>
      JSON.stringify({
        ...claudeCode,
        messages: [
          { role: 'user', content: 'read notes' },
          { role, content: [{ type: 'text', text: 'a reminder' }] },
        ],
      });
    const system = await proxy.handle(call(messages, 'token-open', turns('system')));
    await system.text();
    const tool = await proxy.handle(call(messages, 'token-open', turns('tool')));
    expect([system.status, tool.status, proxy.calls.length]).toEqual([200, 400, 1]);
  });

  test('forwards the additional tools item Codex 0.172 sends, and refuses a hosted tool inside its namespace', async () => {
    const proxy = proxyWith(sse);
    const exec = {
      type: 'custom',
      name: 'exec',
      description: 'Runs code.',
      format: { type: 'text' },
    };
    const withTool = (tool: object): string =>
      JSON.stringify(
        codexSays({
          type: 'additional_tools',
          id: 'at_1',
          role: 'developer',
          tools: [
            { type: 'namespace', name: 'functions', description: 'Tools.', tools: [exec, tool] },
          ],
        }),
      );
    const client = await proxy.handle(call(responses, 'token-open', withTool(exec)));
    await client.text();
    const hosted = await proxy.handle(
      call(responses, 'token-open', withTool(openaiHostedTools[3] ?? {})),
    );
    expect([client.status, hosted.status, proxy.calls.length]).toEqual([200, 400, 1]);
  });

  test('forwards the parsed body, so a duplicate key reads the same here and upstream', async () => {
    const proxy = proxyWith(sse);
    const body = `{"model":"${model}","tools":[{"type":"web_fetch_20250910","name":"web_fetch"}],"tools":[]}`;
    await (await proxy.handle(call(messages, 'token-open', body))).text();
    expect(proxy.calls.map((sent) => sent.body)).toEqual([`{"model":"${model}","tools":[]}`]);
  });

  test.each([
    [
      'claude-code-20250219,interleaved-thinking-2025-05-14,context-management-2025-06-27,advisor-tool-2026-03-01,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20,effort-2025-11-24,thinking-display-updates-2026-08-18',
      'claude-code-20250219,interleaved-thinking-2025-05-14,context-management-2025-06-27,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20,effort-2025-11-24,thinking-display-updates-2026-08-18',
    ],
    [
      'prompt-caching-2024-07-31, mcp-client-2025-11-20,web-fetch-2025-09-10',
      'prompt-caching-2024-07-31',
    ],
    [
      'mcp-client-2025-11-20,code-execution-2025-08-25,files-api-2025-04-14,context-1m-2025-08-07',
      null,
    ],
  ])(
    'forwards only the allowed beta flags of %p and never openai-beta',
    async (sent, forwarded) => {
      const proxy = proxyWith(sse);
      const headers = { 'anthropic-beta': sent, 'openai-beta': 'assistants=v2' };
      await (await proxy.handle(call(messages, 'token-open', undefined, 'POST', headers))).text();
      expect(
        proxy.calls.map((each) => [
          each.headers.get('anthropic-beta'),
          each.headers.get('openai-beta'),
        ]),
      ).toEqual([[forwarded, null]]);
    },
  );
});

describe('a session store', () => {
  test('a session store sends a subscription token as a bearer with the beta flag, and gets the request key', async () => {
    const keys: (string | undefined)[] = [];
    const store = credentialStore(() => Promise.resolve(ok('unused')));
    const proxy = proxyWith(sse, {
      credentialsOf: () => ({
        ...store,
        use: (_host, send, requestKey) => {
          keys.push(requestKey);
          return send(realKey, 'subscription').then((response) => ok(response));
        },
      }),
    });
    await proxy.handle(
      call('/anthropic/v1/messages', 'token-open', `{"model":"${model}"}`, 'POST', {
        'anthropic-beta': 'claude-code-20250219',
      }),
    );
    const headers = proxy.calls[0]?.headers;
    expect([
      headers?.get('authorization'),
      headers?.get('x-api-key'),
      headers?.get('anthropic-beta'),
    ]).toEqual([`Bearer ${realKey}`, null, 'claude-code-20250219,oauth-2025-04-20']);
    expect(keys.map((key) => /^[0-9a-f-]{36}$/.test(key ?? ''))).toEqual([true]);
  });
  test('sends a ChatGPT login to the ChatGPT backend with its account, and an API key to the OpenAI API, with the same body', async () => {
    const store = credentialStore(() => Promise.resolve(ok('unused')));
    const proxy = proxyWith(sse, {
      credentialsOf: () => ({
        ...store,
        use: async (_host, send) => {
          await send('sentinel-access', 'subscription', 'account-1');
          return ok(await send(realKey));
        },
      }),
    });
    const body = JSON.stringify({ model, input: 'hi', stream: true, store: false });
    await proxy.handle(call(responses, 'token-open', body));
    expect(
      proxy.calls.map((each) => [
        each.url,
        each.headers.get('authorization'),
        each.headers.get('chatgpt-account-id'),
        each.headers.get('originator'),
      ]),
    ).toEqual([
      [
        'https://chatgpt.com/backend-api/codex/responses?beta=true',
        'Bearer sentinel-access',
        'account-1',
        'codex_cli_rs',
      ],
      ['https://api.openai.com/v1/responses?beta=true', `Bearer ${realKey}`, null, null],
    ]);
    expect(proxy.calls.map((each) => each.body)).toEqual([body, body]);
  });
});
