import { z } from 'zod';
import type { Scope } from '@edgar/access';
import { routeOfTool, toolListings } from '@edgar/contracts';
import { respond, type Answer } from './answer';
import { admit, answerRoute, jsonOf, sameSiteJson, type PipelineOptions } from './pipeline';

const versions = ['2025-06-18', '2025-03-26'] as const;

const Message = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(200), z.number()]).optional(),
  method: z.string().max(100),
  params: z.record(z.string(), z.unknown()).optional(),
});

type Message = z.output<typeof Message>;

/** A client's answer to a request of ours; this endpoint sends none, so it only acknowledges one. */
const Reply = z
  .union([
    z.looseObject({ jsonrpc: z.literal('2.0'), result: z.unknown() }).refine((v) => 'result' in v),
    z.looseObject({ jsonrpc: z.literal('2.0'), error: z.looseObject({}) }),
  ])
  .refine((v) => !('method' in v));

const Call = z.strictObject({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
});

/** A JSON-RPC result or error for one request. */
type Reply =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string } };

/**
 * Builds the reply of a tool call from the route's answer; a refusal is a tool error the model can read.
 * @param answer The route's answer.
 * @returns The `tools/call` result.
 */
function toolResult(answer: Answer): Reply {
  return {
    result: {
      content: [{ type: 'text', text: JSON.stringify(answer.body) }],
      isError: !answer.body.ok,
    },
  };
}

/**
 * Answers one JSON-RPC request.
 * @param message The parsed message.
 * @param scope Who asks.
 * @param signal When the caller gave up.
 * @param options The pipeline's options and the server version.
 * @returns The reply.
 */
async function reply(
  message: Message,
  scope: Scope,
  signal: AbortSignal,
  options: McpOptions,
): Promise<Reply> {
  if (message.method === 'initialize') {
    const asked = message.params?.['protocolVersion'];
    const protocolVersion = versions.find((version) => version === asked) ?? versions[0];
    return {
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'edgar', version: options.version },
      },
    };
  }
  if (message.method === 'ping') return { result: {} };
  if (message.method === 'tools/list') return { result: { tools: toolListings } };
  if (message.method !== 'tools/call')
    return { error: { code: -32601, message: 'Method not found' } };
  const call = Call.safeParse(message.params);
  const route = call.success ? routeOfTool(call.data.name) : undefined;
  if (!call.success || route === undefined)
    return { error: { code: -32602, message: 'Unknown tool' } };
  return toolResult(
    await answerRoute(route, call.data.arguments ?? {}, { scope, signal }, options),
  );
}

/** What the tool endpoint needs: the pipeline's options, the version it reports, and the protected resource metadata it names when it refuses a sign-in, when OAuth is on. */
export interface McpOptions extends PipelineOptions {
  readonly version: string;
  readonly resourceMetadata?: string | undefined;
}

/**
 * Answers a refused sign-in; a 401 names the protected resource metadata, so an OAuth client finds where to sign in from the address of `/mcp` alone.
 * @param refusal The refusal.
 * @param resourceMetadata The metadata's address, when OAuth is on.
 * @returns The response.
 */
function refusedSignIn(refusal: Answer, resourceMetadata: string | undefined): Response {
  const response = respond(refusal);
  if (refusal.status === 401 && resourceMetadata !== undefined) {
    response.headers.set('www-authenticate', `Bearer resource_metadata="${resourceMetadata}"`);
  }
  return response;
}

/**
 * Answers a message the endpoint cannot read as JSON-RPC.
 * @param code The JSON-RPC error code.
 * @param message Its standard message.
 * @returns The response.
 */
function protocolError(code: number, message: string): Response {
  return Response.json({ jsonrpc: '2.0', id: null, error: { code, message } });
}

/**
 * Builds the stateless tool endpoint on `/mcp`: one JSON-RPC message per POST, answered as JSON, behind the same rate limit, sign-in and routes as the API.
 * @param options What it needs.
 * @returns A function answering one request from one client address.
 */
export function createMcp(
  options: McpOptions,
): (request: Request, address: string) => Promise<Response> {
  return async (request, address) => {
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST' } });
    const refused = sameSiteJson(request);
    if (refused !== undefined) return respond(refused);
    const scope = await admit(request, address, options);
    if (!scope.ok) return refusedSignIn(scope.error, options.resourceMetadata);
    const body = await jsonOf(request, options.maxBodyBytes);
    if (!body.ok) return protocolError(-32700, 'Parse error');
    if (Reply.safeParse(body.value).success) return new Response(null, { status: 202 });
    const message = Message.safeParse(body.value);
    if (!message.success) return protocolError(-32600, 'Invalid Request');
    if (message.data.id === undefined) return new Response(null, { status: 202 });
    const answer = await reply(message.data, scope.value, request.signal, options);
    return Response.json(
      { jsonrpc: '2.0', id: message.data.id, ...answer },
      {
        headers: { 'cache-control': 'no-store' },
      },
    );
  };
}
