import { routeOfTool, routes } from '@edgar/contracts';
import { err, memberId, ok, type Authentication } from '@edgar/core';
import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { createTokenAuthentication } from '../../src/handlers/tokens';
import { createLimiter } from '../../src/http/rate';
import { createMcp } from '../../src/http/mcp';

const member = memberId.parse('0195f0a0-0000-7000-8000-000000000001');
const accepting: Authentication = async () =>
  ok({ subject: 'subject-1', email: 'one@example.com' });
const refusing: Authentication = async () =>
  err({ code: 'error_test_signature', kind: 'unauthenticated', message: 'bad', fix: 'x' });

const Reply = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number() }).optional(),
});

/**
 * Builds the tool endpoint for one test.
 * @param authentication The authentication it mounts.
 * @param resourceMetadata The protected resource metadata a refused sign-in names, when OAuth is on.
 * @returns The endpoint.
 */
function setup(authentication: Authentication = accepting, resourceMetadata?: string) {
  return createMcp({
    resourceMetadata,
    access: {
      authentications: [authentication],
      members: async () => ok({ id: member, roles: { workspace: 'viewer', projects: new Map() } }),
      refused: () => undefined,
    },
    handlers: {
      runsGet: async () =>
        err({ code: 'error_run_not_found', kind: 'not_found', message: 'No such run.', fix: 'x' }),
    },
    limits: {
      failures: createLimiter({ limit: 100, windowMs: 60_000 }),
      member: createLimiter({ limit: 100, windowMs: 60_000 }),
    },
    log: { log: () => undefined },
    maxBodyBytes: 4096,
    version: '0.0.0',
  });
}

/**
 * Sends one JSON-RPC message.
 * @param endpoint The endpoint.
 * @param message The message.
 * @returns The status and the parsed reply when there is one.
 */
async function call(endpoint: ReturnType<typeof setup>, message: unknown) {
  const response = await endpoint(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
    }),
    '127.0.0.1',
  );
  const text = await response.text();
  return { status: response.status, text };
}

/**
 * Reads a reply body.
 * @param text The body.
 * @returns The parsed reply.
 */
function parsed(text: string) {
  return Reply.parse(JSON.parse(text));
}

describe('the tool endpoint', () => {
  it('names the protocol version it was asked for when it speaks it', async () => {
    const { text } = await call(setup(), {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    });
    expect(parsed(text).result).toMatchObject({ protocolVersion: '2025-03-26' });
  });

  it('lists the read tools of the route table and no admin route', async () => {
    const { text } = await call(setup(), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = z
      .object({ tools: z.array(z.object({ name: z.string() })) })
      .parse(parsed(text).result);
    const names = tools.tools.map((tool) => tool.name);
    expect(names).toContain('runs_list');
    expect(names).toContain('logs_query');
    const admin = names.filter((name) => {
      const route = routeOfTool(name);
      return route === undefined || routes[route].role === 'admin';
    });
    expect(admin).toEqual([]);
  });

  it('answers a tool call with the route outcome, a refusal as a tool error', async () => {
    const { text } = await call(setup(), {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'runs_get', arguments: { runId: '0195f0a0-0000-7000-8000-0000000000aa' } },
    });
    const result = z
      .object({ isError: z.boolean(), content: z.array(z.object({ text: z.string() })) })
      .parse(parsed(text).result);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({
      error: { code: 'not_found' },
    });
  });

  it('refuses an unknown tool, an unknown method and a message that is not JSON-RPC', async () => {
    const endpoint = setup();
    const tool = await call(endpoint, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'x' },
    });
    expect(parsed(tool.text).error?.code).toBe(-32602);
    const method = await call(endpoint, { jsonrpc: '2.0', id: 5, method: 'resources/list' });
    expect(parsed(method.text).error?.code).toBe(-32601);
    const invalid = await call(endpoint, [{ jsonrpc: '2.0', id: 6, method: 'ping' }]);
    expect(parsed(invalid.text).error?.code).toBe(-32600);
  });

  it('answers -32700 to a body that is not JSON, and refuses a cross-site post', async () => {
    const endpoint = setup();
    const broken = await endpoint(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"jsonrpc":',
      }),
      '127.0.0.1',
    );
    expect(parsed(await broken.text()).error?.code).toBe(-32700);
    const crossSite = await endpoint(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      '127.0.0.1',
    );
    expect(crossSite.status).toBe(403);
  });

  it('acknowledges a client reply with 202', async () => {
    const { status } = await call(setup(), { jsonrpc: '2.0', id: 9, result: {} });
    expect(status).toBe(202);
  });

  it('accepts a notification with 202 and no body', async () => {
    const { status, text } = await call(setup(), {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(status).toBe(202);
    expect(text).toBe('');
  });

  it('refuses an unsigned request before reading the message', async () => {
    const { status } = await call(setup(refusing), { jsonrpc: '2.0', id: 7, method: 'tools/list' });
    expect(status).toBe(401);
  });

  it('names where to sign in with OAuth when it refuses a request with no token or a revoked one', async () => {
    const metadata = 'https://edgar.example.com/.well-known/oauth-protected-resource';
    const revoked = createTokenAuthentication(async () => ok(undefined));
    const send = (authentication: Authentication, token?: string) =>
      setup(authentication, metadata)(
        new Request('http://localhost/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        }),
        '127.0.0.1',
      );
    const answers = await Promise.all([
      send(refusing),
      send(revoked, `edgar_pat_${'A'.repeat(43)}`),
    ]);
    const plain = await call(setup(refusing), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect([
      ...answers.map((answer) => [answer.status, answer.headers.get('www-authenticate')]),
      plain.status,
    ]).toEqual([
      [401, `Bearer resource_metadata="${metadata}"`],
      [401, `Bearer resource_metadata="${metadata}"`],
      401,
    ]);
  });
});
