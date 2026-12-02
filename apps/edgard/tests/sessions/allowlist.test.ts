import { describe, expect, test } from 'bun:test';
import { ok, type Problem } from '@edgar/core';
import { anthropic } from '@edgar/extension-anthropic';
import { openai } from '@edgar/extension-openai';
import {
  credentialStore,
  proxyHandler,
  type ProxyOptions,
  type ProxySession,
} from '@edgar/runtime';

const realKey = 'sentinel-real-credential';
const model = 'claude-haiku-5-5';
const open: ProxySession = {
  sessionId: 's1',
  model,
  ended: false,
  sessionCapMicroUsd: 1_000,
  runCapMicroUsd: null,
};

/** What a test proxy saw. */
interface Seen {
  readonly handle: (request: Request) => Promise<Response>;
  readonly calls: { readonly url: string; readonly headers: Headers; readonly body: string }[];
  readonly refused: { readonly sessionId: string; readonly refusal: Problem }[];
}

/**
 * Builds the proxy over the real model providers, with an upstream that answers the same way and keeps what it got.
 * @param answer The upstream's answer.
 * @param overrides Options to replace.
 * @returns What the proxy saw.
 */
function proxyWith(answer: () => Response, overrides: Partial<ProxyOptions> = {}): Seen {
  const calls: Seen['calls'] = [];
  const refused: Seen['refused'] = [];
  const handle = proxyHandler({
    routes: [anthropic, openai],
    sessionOf: (token) => (token === 'token-open' ? open : undefined),
    spendOf: () => Promise.resolve({ session: 0, run: 0 }),
    credentials: credentialStore(() => Promise.resolve(ok(realKey))),
    upstream: (url, init) => {
      calls.push({
        url,
        headers: new Headers(init.headers),
        body: typeof init.body === 'string' ? init.body : '',
      });
      return Promise.resolve(answer());
    },
    priced: (name) => name === model,
    record: () => Promise.resolve(),
    lost: () => undefined,
    refused: (session, refusal) => {
      refused.push({ sessionId: session.sessionId, refusal });
    },
    bodyLimit: 1_048_576,
    ...overrides,
  });
  return { handle, calls, refused };
}

/**
 * Builds a client request to the proxy, signed with a session token.
 * @param path The proxy path.
 * @param token The session token.
 * @param body The body.
 * @param method The method.
 * @param headers More headers.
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

const sse = (): Response =>
  new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } });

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
