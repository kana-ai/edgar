import type { Readable, Writable } from 'node:stream';
import { isFields } from './files.ts';

/** The fields of a message. */
export type Fields = Readonly<Record<string, unknown>>;

/** What a call answered, or why it failed. */
export type Answer =
  | { readonly ok: true; readonly value: Fields }
  | { readonly ok: false; readonly reason: string };

/** Calls one method of the browser. */
type Call = (method: string, parameters?: Fields) => Promise<Answer>;

/** Hears the events of a page. */
export type Listener = (method: string, parameters: Fields) => void;

/** One page of the browser. */
export interface Page {
  readonly call: Call;
  readonly listen: (listener: Listener) => void;
  readonly close: () => void;
}

/** A browser spoken to over its pipes. */
export interface Wire {
  readonly call: Call;
  readonly page: (session: string) => Page;
  readonly end: (reason: string) => void;
}

/**
 * Reads one field of a message that is an object itself.
 * @param fields The message.
 * @param name The field.
 * @returns The field, empty when it is no object.
 */
export function inner(fields: Fields, name: string): Fields {
  const value = fields[name];
  return isFields(value) ? value : {};
}

/**
 * Reads the messages a browser writes, each ended by a NUL byte.
 * @param output What the browser writes.
 * @param receive Gets each message.
 */
function readMessages(output: Readable, receive: (message: Fields) => void): void {
  const decoder = new TextDecoder();
  let rest = '';
  output.on('data', (chunk: Uint8Array) => {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split('\0');
    rest = parts.pop() ?? '';
    for (const part of parts) {
      const message: unknown = JSON.parse(part);
      if (isFields(message)) receive(message);
    }
  });
}

/**
 * Gives a message to the call that waits for it, or to the listeners of its page.
 * @param message The message.
 * @param waiting The calls that wait, by their id.
 * @param listeners The listeners, by their page.
 */
function deliver(
  message: Fields,
  waiting: Map<unknown, (answer: Answer) => void>,
  listeners: ReadonlyMap<string, readonly Listener[]>,
): void {
  const answer = waiting.get(message['id']);
  if (answer === undefined) {
    const heard = listeners.get(String(message['sessionId'])) ?? [];
    for (const listener of heard) listener(String(message['method']), inner(message, 'params'));
    return;
  }
  waiting.delete(message['id']);
  if (message['error'] === undefined) answer({ ok: true, value: inner(message, 'result') });
  else answer({ ok: false, reason: String(inner(message, 'error')['message']) });
}

/**
 * Speaks the browser's protocol over its pipes, one JSON message between two NUL bytes.
 * @param input What the browser reads.
 * @param output What the browser writes.
 * @param patience How long a call waits for its answer, in milliseconds.
 * @returns The wire.
 */
export function wire(input: Writable, output: Readable, patience = 30_000): Wire {
  let last = 0;
  let ended: string | undefined;
  const waiting = new Map<unknown, (answer: Answer) => void>();
  const listeners = new Map<string, Listener[]>();
  readMessages(output, (message) => {
    deliver(message, waiting, listeners);
  });
  const calls =
    (session?: string): Call =>
    (method, parameters = {}) => {
      if (ended !== undefined) return Promise.resolve({ ok: false, reason: ended });
      return new Promise((resolve) => {
        last += 1;
        const id = last;
        const late = setTimeout(() => {
          waiting.delete(id);
          resolve({ ok: false, reason: `no answer to ${method}` });
        }, patience);
        waiting.set(id, (answer) => {
          clearTimeout(late);
          resolve(answer);
        });
        const named = session === undefined ? {} : { sessionId: session };
        input.write(`${JSON.stringify({ id, method, params: parameters, ...named })}\0`);
      });
    };
  return {
    call: calls(),
    page: (session) => {
      const heard: Listener[] = [];
      listeners.set(session, heard);
      return {
        call: calls(session),
        listen: (listener) => {
          heard.push(listener);
        },
        close: () => {
          listeners.delete(session);
        },
      };
    },
    end: (reason) => {
      ended = reason;
      for (const answer of waiting.values()) answer({ ok: false, reason });
      waiting.clear();
    },
  };
}
