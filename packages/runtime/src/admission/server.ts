import { describeThrown, fromThrowing, type Result } from '@edgar/core';
import type { Socket, SocketHandler } from 'bun';
import type { Desk } from './desk';
import { judge, type GuardOptions } from './guard';
import {
  GuardRequest,
  ToolCallRequest,
  ToolListRequest,
  decodeLine,
  denied,
  encodeLine,
  requestLimit,
  type GuardAnswer,
  type ToolAnswer,
  type HostCall,
} from './protocol';

/** A listening guard; disposing it stops listening. */
export interface GuardServer extends AsyncDisposable {
  readonly socket: string;
}

/** The decisions a guard already made, by call id, with the input each was made for. */
type Decided = Map<string, { readonly input: string; readonly answer: Promise<GuardAnswer> }>;

/**
 * Answers one request line; a call id asked again with the same input gets the same answer, judged and recorded once, and with another input is denied; a malformed line is denied and, having no call id, not recorded.
 * @param options The guard's options.
 * @param decided The decisions so far.
 * @param line The request line.
 * @returns The answer line.
 */
async function answerLine(options: GuardOptions, decided: Decided, line: string): Promise<string> {
  const request = decodeLine(GuardRequest, line);
  if (!request.ok) return encodeLine(denied('the request is malformed'));
  const input = JSON.stringify(request.value.input);
  const earlier = decided.get(request.value.callId);
  if (earlier !== undefined)
    return encodeLine(
      earlier.input === input
        ? await earlier.answer
        : denied('this call id was already decided for another input'),
    );
  const answer = judge(options, request.value);
  decided.set(request.value.callId, { input, answer });
  return encodeLine(await answer);
}

/**
 * Finds the desk a caller may use: the session's, for a caller with the session's key, since a socket's path is no secret.
 * @param options The guard's options.
 * @param key The caller's key.
 * @returns The desk, or undefined for a caller without the key or a session that holds no tool.
 */
function deskFor(options: GuardOptions, key: string): Desk | undefined {
  return options.desk?.admits(key) === true ? options.desk : undefined;
}

/**
 * Runs a call for a session, once its policy allows the call; the session's own hook is never trusted to have asked, and a caller without the session's key has nothing judged.
 * @param options The guard's options.
 * @param request The call.
 * @param signal Cancels the call.
 * @returns The tool's answer, or why it was not run.
 */
async function runCall(
  options: GuardOptions,
  { key, callId, tool, input }: HostCall,
  signal: AbortSignal,
): Promise<ToolAnswer> {
  const desk = deskFor(options, key);
  if (desk === undefined) return { ok: false, text: 'This session holds no such tool.' };
  const { decision, reason } = await judge(options, { callId, tool, input });
  if (decision === 'deny') return { ok: false, text: `denied: ${reason}` };
  return desk.run(tool, input, signal);
}

/** One open connection: what it sent so far, what it is still owed, and the abort of the call it waits for. */
interface Connection {
  readonly decoder: TextDecoder;
  buffer: string;
  owed: Uint8Array;
  readonly gone: AbortController;
}

/**
 * Writes what a connection is owed, as much as its socket takes now, and ends it once all is written; a connection owed nothing yet stays open.
 * @param socket The connection.
 */
function flush(socket: Socket<Connection>): void {
  if (socket.data.owed.length === 0) return;
  const written = socket.write(socket.data.owed);
  if (written < 0) return;
  socket.data.owed = socket.data.owed.subarray(written);
  if (socket.data.owed.length === 0) socket.end();
}

/**
 * Answers one line: the session's tools, a call to run, or else a call to judge.
 * @param options The guard's options.
 * @param decided The decisions so far.
 * @param line The line.
 * @param signal Cancels a running call.
 * @returns The answer line.
 */
async function replyTo(
  options: GuardOptions,
  decided: Decided,
  line: string,
  signal: AbortSignal,
): Promise<string> {
  const list = decodeLine(ToolListRequest, line);
  if (list.ok) return encodeLine({ tools: [...(deskFor(options, list.value.key)?.tools ?? [])] });
  const call = decodeLine(ToolCallRequest, line);
  return call.ok
    ? encodeLine(await runCall(options, call.value, signal))
    : answerLine(options, decided, line);
}

/**
 * Reads what a connection sends and answers its first line; a guard bug answers deny, then crashes the process.
 * @param options The guard's options.
 * @returns The socket handlers.
 */
function handlers(options: GuardOptions): SocketHandler<Connection> {
  const decided: Decided = new Map();
  return {
    open: (socket) => {
      socket.data = {
        decoder: new TextDecoder(),
        buffer: '',
        owed: new Uint8Array(),
        gone: new AbortController(),
      };
    },
    drain: flush,
    close: (socket) => {
      socket.data.gone.abort();
    },
    data: (socket, chunk) => {
      socket.data.buffer += socket.data.decoder.decode(chunk, { stream: true });
      const end = socket.data.buffer.indexOf('\n');
      if (end === -1 && socket.data.buffer.length <= requestLimit) return;
      const line = end === -1 ? '' : socket.data.buffer.slice(0, end);
      socket.data.buffer = '';
      replyTo(options, decided, line, socket.data.gone.signal).then(
        (answer) => {
          socket.data.owed = new TextEncoder().encode(answer);
          flush(socket);
        },
        (thrown: unknown) => {
          socket.end(encodeLine(denied('the guard failed')));
          throw thrown;
        },
      );
    },
  };
}

/**
 * Starts a session's guard on a unix socket: one request line per connection, one answer line back; disposing it closes every connection, which cancels the calls they wait for.
 * @param options The guard's options.
 * @returns The listening guard, or why the socket could not be opened.
 */
export function startGuard(options: GuardOptions): Result<GuardServer, string> {
  const listening = fromThrowing(
    () => Bun.listen<Connection>({ unix: options.socket, socket: handlers(options) }),
    describeThrown,
  );
  if (!listening.ok) return listening;
  return {
    ok: true,
    value: {
      socket: options.socket,
      [Symbol.asyncDispose]: () => {
        listening.value.stop(true);
        return Promise.resolve();
      },
    },
  };
}
