import { z } from 'zod';
import type { DockerFetch } from '../../src/client/engine';

const Fixture = z.strictObject({
  status: z.int().min(100).max(599),
  headers: z.record(z.string().max(100), z.string().max(2000)),
  body: z.unknown(),
});

/**
 * Loads a documented Docker answer from this folder as a response.
 * @param name The fixture's path without `.json`.
 * @returns The response.
 */
export async function fixture(name: string): Promise<Response> {
  const text = await Bun.file(new URL(`./${name}.json`, import.meta.url)).text();
  const found = Fixture.parse(JSON.parse(text));
  return new Response(JSON.stringify(found.body), { status: found.status, headers: found.headers });
}

/**
 * Builds one frame of Docker's multiplexed stream.
 * @param stream 1 for stdout, 2 for stderr.
 * @param text The payload.
 * @returns The header and payload bytes.
 */
export function frame(stream: 1 | 2, text: string): Uint8Array {
  const payload = new TextEncoder().encode(text);
  const header = new Uint8Array(8);
  header[0] = stream;
  new DataView(header.buffer).setUint32(4, payload.byteLength);
  return new Uint8Array([...header, ...payload]);
}

/**
 * Builds a multiplexed logs answer from frames.
 * @param frames The frames.
 * @returns The response.
 */
export function multiplexed(frames: readonly Uint8Array[]): Response {
  return new Response(new Blob([...frames]), {
    status: 200,
    headers: { 'content-type': 'application/vnd.docker.multiplexed-stream' },
  });
}

/** A fake Docker fetcher that answers by path prefix and records every path. */
export interface FakeEngine {
  readonly fetch: DockerFetch;
  readonly paths: string[];
}

/**
 * Builds a fake Docker fetcher from answers keyed by path prefix; each call takes the next answer of its prefix, and a call with none left is a test bug.
 * @param routes The answers by path prefix, such as `/containers/json`.
 * @returns The fetcher and the paths it received.
 */
export function engine(
  routes: Readonly<Record<string, readonly (Response | Error)[]>>,
): FakeEngine {
  const paths: string[] = [];
  const queues = new Map(Object.entries(routes).map(([prefix, answers]) => [prefix, [...answers]]));
  return {
    paths,
    fetch: async (path) => {
      paths.push(path);
      const queue = [...queues.entries()].find(([prefix]) => path.startsWith(prefix))?.[1];
      const next = queue?.shift();
      if (next === undefined) throw new Error(`no answer left for ${path}`);
      if (next instanceof Error) throw next;
      return next;
    },
  };
}
