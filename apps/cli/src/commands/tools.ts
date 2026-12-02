import { fromThrowing } from '@edgar/core';
import { callTool, listTools } from '@edgar/runtime';
import { z } from 'zod';
import { exitCodes, type Output } from './terminal';

/** What `edgar tools` needs: the session's guard socket, and the messages, one a line. */
interface ToolsInput {
  readonly socket: string;
  readonly lines: AsyncIterable<string>;
}

/** How the command reaches the session's guard. */
export interface ToolHost {
  readonly list: typeof listTools;
  readonly call: typeof callTool;
}

/** The protocol versions spoken, newest first. */
const versions = ['2025-06-18', '2025-03-26'] as const;

/** How long the guard may take to list the tools. */
const listMilliseconds = 10_000;

/** How long the guard may take to judge and run one call: longer than its wait for a reviewer or a person and the tool's own limit together. */
const callMilliseconds = 150_000;

const Message = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

const Call = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

/** A JSON-RPC result or error for one request. */
type Reply =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string } };

/**
 * Builds an error reply.
 * @param code The JSON-RPC error code.
 * @param message What went wrong.
 * @returns The reply.
 */
function refusal(code: number, message: string): Reply {
  return { error: { code, message } };
}

/**
 * Asks the host to run one call, under a call id of its own.
 * @param socket The guard's socket.
 * @param params The call's parameters.
 * @param host How the guard is reached.
 * @returns The reply; a call the host did not run is a tool error the agent reads.
 */
async function ran(socket: string, params: unknown, host: ToolHost): Promise<Reply> {
  const call = Call.safeParse(params);
  if (!call.success) return refusal(-32602, 'Invalid params');
  const request = {
    callId: crypto.randomUUID(),
    tool: call.data.name,
    input: call.data.arguments,
  };
  const answer = await host.call(socket, request, callMilliseconds);
  return { result: { content: [{ type: 'text', text: answer.text }], isError: !answer.ok } };
}

/**
 * Answers one request.
 * @param socket The guard's socket.
 * @param message The request.
 * @param host How the guard is reached.
 * @returns The reply.
 */
async function replyTo(
  socket: string,
  message: z.infer<typeof Message>,
  host: ToolHost,
): Promise<Reply> {
  switch (message.method) {
    case 'initialize': {
      const asked = message.params?.['protocolVersion'];
      const protocolVersion = versions.find((version) => version === asked) ?? versions[0];
      const serverInfo = { name: 'edgar', version: '1' };
      return { result: { protocolVersion, capabilities: { tools: {} }, serverInfo } };
    }
    case 'ping':
      return { result: {} };
    case 'tools/list': {
      const listed = await host.list(socket, listMilliseconds);
      return listed.ok ? { result: { tools: listed.value } } : refusal(-32603, listed.error);
    }
    case 'tools/call':
      return ran(socket, message.params, host);
    default:
      return refusal(-32601, 'Method not found');
  }
}

/**
 * Answers one line, unless it asks for nothing.
 * @param input The command's input.
 * @param line The line.
 * @param output Where to write.
 * @param host How the guard is reached.
 * @returns Once the answer is written.
 */
async function answer(
  input: ToolsInput,
  line: string,
  output: Output,
  host: ToolHost,
): Promise<void> {
  const json = fromThrowing(
    (): unknown => JSON.parse(line),
    () => undefined,
  );
  const message = json.ok ? Message.safeParse(json.value) : undefined;
  if (message?.success !== true) {
    const found = json.ok ? refusal(-32600, 'Invalid Request') : refusal(-32700, 'Parse error');
    output.print(JSON.stringify({ jsonrpc: '2.0', id: null, ...found }));
    return;
  }
  const { id } = message.data;
  if (id === undefined) return;
  const reply = await replyTo(input.socket, message.data, host);
  output.print(JSON.stringify({ jsonrpc: '2.0', id, ...reply }));
}

/**
 * Serves a session's tools over stdin and stdout as an MCP server; the host judges and runs each call, so this program holds no credential. A call that runs does not hold up the next message.
 * @param input The guard's socket and the messages.
 * @param output Where to write.
 * @param host How the guard is reached; the socket client unless a test passes a fake.
 * @returns The exit code, once the messages end and every call is answered.
 */
export async function tools(
  input: ToolsInput,
  output: Output,
  host: ToolHost = { list: listTools, call: callTool },
): Promise<number> {
  const running: Promise<void>[] = [];
  for await (const line of input.lines) running.push(answer(input, line, output, host));
  await Promise.all(running);
  return exitCodes.ok;
}
