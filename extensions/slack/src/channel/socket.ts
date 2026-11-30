import {
  err,
  ok,
  fromThrowing,
  type Connector,
  type Fetcher,
  type Problem,
  type ProviderError,
  type Result,
  type Secret,
  type Socket,
} from '@edgar/core';
import { z } from 'zod';
import { slack } from '../client/api';
import { badAnswer } from '../client/mapping';
import { Envelope } from './events';

/** The first wait before connecting again, in milliseconds. */
const baseDelay = 1_000;

/** The longest wait before connecting again: five minutes. */
const maximumDelay = 300_000;

/**
 * How long to wait before the next connect: doubling from one second, capped at five minutes, with half of it random so many instances spread out.
 * @param attempt How many connects in a row failed before this wait, from 0.
 * @param random A number from 0 to 1.
 * @returns The wait, in milliseconds.
 */
export function backoff(attempt: number, random: number): number {
  const ceiling = Math.min(maximumDelay, baseDelay * 2 ** Math.min(attempt, 20));
  return Math.round(ceiling / 2 + (random * ceiling) / 2);
}

const Opened = z.object({ url: z.string().min(1).max(2000) });

/**
 * Asks Slack for a Socket Mode URL with the app token.
 * @param fetch The host's fetcher.
 * @param token The app-level token.
 * @param signal Cancels the call.
 * @returns The wss URL, or the classified failure.
 */
export async function socketUrl(
  fetch: Fetcher,
  token: Secret,
  signal: AbortSignal,
): Promise<Result<string, ProviderError>> {
  const method = 'apps.connections.open';
  const answer = await slack({ fetch, token, method, body: {}, target: undefined }, signal);
  if (!answer.ok) return answer;
  const parsed = Opened.safeParse(answer.value);
  if (parsed.success) return ok(parsed.data.url);
  return err(badAnswer({ operation: method, target: undefined, read: false }, parsed.error.issues));
}

/**
 * Reads one Socket Mode frame.
 * @param data The frame's text.
 * @returns The envelope, or undefined for a frame that is not one.
 */
function envelopeOf(data: string): Envelope | undefined {
  const json = fromThrowing(
    (): unknown => JSON.parse(data),
    () => undefined,
  );
  const parsed = Envelope.safeParse(json.ok ? json.value : undefined);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Runs one Socket Mode connection: acknowledges every envelope before handing it on, and ends when the socket closes, Slack asks for a new connection, or the signal aborts.
 * @param connect The guarded websocket connector.
 * @param url The wss URL.
 * @param deliver Takes each envelope that carries something.
 * @param signal Ends the connection.
 * @param greet Called when Slack greets the connection.
 * @returns Whether Slack greeted the connection, or why it could not open.
 */
export function connection(
  connect: Connector,
  url: string,
  deliver: (envelope: Envelope) => void,
  signal: AbortSignal,
  greet: () => void,
): Promise<Result<{ readonly greeted: boolean }, Problem>> {
  return new Promise((resolve) => {
    let greeted = false;
    let socket: Socket | undefined;
    const finish = (): void => {
      signal.removeEventListener('abort', finish);
      socket?.close();
      resolve(ok({ greeted }));
    };
    const opened = connect(url, {
      message: (data) => {
        const envelope = envelopeOf(data);
        if (envelope === undefined) return;
        if (envelope.envelope_id !== undefined) {
          socket?.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
        }
        if (envelope.type === 'hello') {
          greeted = true;
          greet();
        } else if (envelope.type === 'disconnect') finish();
        else deliver(envelope);
      },
      close: finish,
    });
    if (!opened.ok) return resolve(err(opened.error));
    socket = opened.value;
    if (signal.aborted) return finish();
    signal.addEventListener('abort', finish, { once: true });
    return undefined;
  });
}
