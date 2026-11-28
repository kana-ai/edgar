import type { Connector, SocketHandlers } from '@edgar/core';

/**
 * Loads a documented Socket Mode frame from the envelopes folder.
 * @param name The frame's file name without `.json`.
 * @returns The frame's text, as Slack sends it.
 */
export async function frame(name: string): Promise<string> {
  return Bun.file(new URL(`./envelopes/${name}.json`, import.meta.url)).text();
}

/** A fake websocket connector: what it opened, what was sent on it in order with what was handled, and the handlers to drive it. */
export interface FakeSockets {
  readonly connect: Connector;
  readonly opened: string[];
  readonly log: string[];
  readonly handlers: SocketHandlers[];
}

/**
 * Builds a fake connector that records each socket's sends into a shared log.
 * @param log The shared log of sends and handled events, in order.
 * @returns The connector and its records.
 */
export function fakeSockets(log: string[] = []): FakeSockets {
  const opened: string[] = [];
  const handlers: SocketHandlers[] = [];
  return {
    opened,
    log,
    handlers,
    connect: (url, given) => {
      opened.push(url);
      handlers.push(given);
      return {
        ok: true,
        value: {
          send: (data) => {
            log.push(`sent ${data}`);
          },
          close: () => {
            log.push('closed');
          },
        },
      };
    },
  };
}
