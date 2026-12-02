import { err, fromPromise, ok, type Result } from '@edgar/core';
import {
  GuardAnswer,
  ToolAnswer,
  ToolList,
  decodeLine,
  denied,
  encodeLine,
  type GuardRequest,
  type HostCall,
  type ListedTool,
} from './protocol';

/**
 * Sends one line to a session's guard and reads the line it answers.
 * @param socket The guard's unix socket path.
 * @param line The line.
 * @param timeoutMilliseconds How long to wait for the answer.
 * @returns The answer line, or why none came: a timeout, or a refused, failed or closed socket.
 */
async function exchange(
  socket: string,
  line: string,
  timeoutMilliseconds: number,
): Promise<Result<string, string>> {
  const answer = Promise.withResolvers<Result<string, string>>();
  const decoder = new TextDecoder();
  let buffer = '';
  const timer = setTimeout(() => {
    answer.resolve(err('the guard did not answer in time'));
  }, timeoutMilliseconds);
  const connected = await fromPromise(
    () =>
      Bun.connect({
        unix: socket,
        socket: {
          open: (open) => {
            open.write(line);
          },
          data: (_open, chunk) => {
            buffer += decoder.decode(chunk, { stream: true });
            const end = buffer.indexOf('\n');
            if (end !== -1) answer.resolve(ok(buffer.slice(0, end)));
          },
          close: () => {
            answer.resolve(err('the guard closed the connection without an answer'));
          },
          error: () => {
            answer.resolve(err('the guard connection failed'));
          },
        },
      }),
    () => undefined,
  );
  if (!connected.ok) answer.resolve(err('the guard is unreachable'));
  const result = await answer.promise;
  clearTimeout(timer);
  if (connected.ok) connected.value.end();
  return result;
}

/**
 * Asks a session's guard about one call; every failure, a timeout, a refused or closed socket or a malformed answer, is a deny.
 * @param socket The guard's unix socket path.
 * @param request The call.
 * @param timeoutMilliseconds How long to wait for the answer.
 * @returns The answer.
 */
export async function askGuard(
  socket: string,
  request: GuardRequest,
  timeoutMilliseconds: number,
): Promise<GuardAnswer> {
  const line = await exchange(socket, encodeLine(request), timeoutMilliseconds);
  if (!line.ok) return denied(line.error);
  const decoded = decodeLine(GuardAnswer, line.value);
  return decoded.ok ? decoded.value : denied('the guard answer is malformed');
}

/**
 * Asks the host to run one call for a session, through the session's guard; every failure is an answer that says why.
 * @param socket The guard's unix socket path.
 * @param request The call, with the session's key.
 * @param timeoutMilliseconds How long to wait for the answer.
 * @returns What the tool answered, or why it did not.
 */
export async function callTool(
  socket: string,
  request: HostCall,
  timeoutMilliseconds: number,
): Promise<ToolAnswer> {
  const line = await exchange(socket, encodeLine({ run: true, ...request }), timeoutMilliseconds);
  if (!line.ok) return { ok: false, text: line.error };
  const decoded = decodeLine(ToolAnswer, line.value);
  return decoded.ok ? decoded.value : { ok: false, text: 'the answer is malformed' };
}

/**
 * Asks a session's guard what tools the session holds.
 * @param socket The guard's unix socket path.
 * @param key The session's key.
 * @param timeoutMilliseconds How long to wait for the answer.
 * @returns The tools, or why none came.
 */
export async function listTools(
  socket: string,
  key: string,
  timeoutMilliseconds: number,
): Promise<Result<readonly ListedTool[], string>> {
  const line = await exchange(socket, encodeLine({ list: true, key }), timeoutMilliseconds);
  if (!line.ok) return line;
  const decoded = decodeLine(ToolList, line.value);
  return decoded.ok ? ok(decoded.value.tools) : err('the answer is malformed');
}

/**
 * Tells whether a guard listens on a socket, by connecting and closing at once.
 * @param socket The guard's unix socket path.
 * @returns Whether the connection opened.
 */
export async function guardReachable(socket: string): Promise<boolean> {
  const connected = await fromPromise(
    () => Bun.connect({ unix: socket, socket: { data: () => undefined } }),
    () => undefined,
  );
  if (connected.ok) connected.value.end();
  return connected.ok;
}
