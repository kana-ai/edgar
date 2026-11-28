import { operationId, upstreamId, type Fetcher, type OwedWrite, type Slot } from '@edgar/core';
import { z } from 'zod';

const Fixture = z.strictObject({
  status: z.int().min(100).max(599),
  headers: z.record(z.string().max(100), z.string().max(2000)),
  body: z.unknown(),
});

/**
 * Builds a response from a status, a JSON body and headers.
 * @param status The HTTP status.
 * @param body The body, sent as JSON; `null` sends none.
 * @param headers The headers.
 * @returns The response.
 */
export function answer(
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = { 'content-type': 'application/json' },
): Response {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

/**
 * Loads a captured vendor answer from this folder.
 * @param name The fixture's path without `.json`.
 * @returns The status, headers and body as the vendor sent them.
 */
export async function captured(name: string): Promise<z.output<typeof Fixture>> {
  const text = await Bun.file(new URL(`./${name}.json`, import.meta.url)).text();
  const json: unknown = JSON.parse(text);
  return Fixture.parse(json);
}

/**
 * Loads a captured vendor answer as a response.
 * @param name The fixture's path without `.json`.
 * @returns The response.
 */
export async function fixture(name: string): Promise<Response> {
  const found = await captured(name);
  return answer(found.status, found.body, found.headers);
}

/** One request the fake fetcher received, with its JSON body parsed. */
interface Sent {
  readonly url: string;
  readonly init: RequestInit;
  readonly headers: Headers;
  readonly body: unknown;
}

/** A fake fetcher that answers each call with the next response, or rejects with the next error. */
export interface Replay {
  readonly fetch: Fetcher;
  readonly sent: Sent[];
}

/**
 * Builds a fake fetcher from a list of answers; a call past the end is a test bug.
 * @param answers The responses or errors, in order.
 * @returns The fetcher and what it received.
 */
export function replay(answers: readonly (Response | Error)[]): Replay {
  const sent: Sent[] = [];
  const queue = [...answers];
  return {
    sent,
    fetch: async (url, init) => {
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      sent.push({ url, init, headers: new Headers(init.headers), body });
      const next = queue.shift();
      if (next === undefined) throw new Error(`no answer left for ${url}`);
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

/**
 * Builds an owed write for one slot.
 * @param slot The slot.
 * @param desired The desired value.
 * @returns The owed write, queued at a fixed time.
 */
export function owed(slot: Slot, desired: string): OwedWrite {
  return {
    operationId: operationId('row-1', 1),
    target: upstreamId.parse('5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01'),
    slot,
    desired,
    queuedAt: new Date('2026-11-20T10:00:00.000Z'),
  };
}
