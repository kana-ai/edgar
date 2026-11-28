import { fromPromise } from '@edgar/core';
import { GuardAnswer, decodeLine, denied, encodeLine, type GuardRequest } from './protocol';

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
  const answer = Promise.withResolvers<GuardAnswer>();
  let buffer = '';
  const timer = setTimeout(() => {
    answer.resolve(denied('the guard did not answer in time'));
  }, timeoutMilliseconds);
  const connected = await fromPromise(
    () =>
      Bun.connect({
        unix: socket,
        socket: {
          open: (open) => {
            open.write(encodeLine(request));
          },
          data: (_open, chunk) => {
            buffer += chunk.toString();
            const end = buffer.indexOf('\n');
            if (end === -1) return;
            const decoded = decodeLine(GuardAnswer, buffer.slice(0, end));
            answer.resolve(decoded.ok ? decoded.value : denied('the guard answer is malformed'));
          },
          close: () => {
            answer.resolve(denied('the guard closed the connection without an answer'));
          },
          error: () => {
            answer.resolve(denied('the guard connection failed'));
          },
        },
      }),
    () => undefined,
  );
  if (!connected.ok) answer.resolve(denied('the guard is unreachable'));
  const result = await answer.promise;
  clearTimeout(timer);
  if (connected.ok) connected.value.end();
  return result;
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
