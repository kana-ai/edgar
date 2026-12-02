import { afterAll, describe, expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { addressIn, ready } from '../../src/program/launch.ts';

const servers: ReturnType<typeof createServer>[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

/**
 * Serves one status.
 * @param status The status.
 * @returns The port.
 */
async function answering(status: number): Promise<number> {
  const server = createServer((_, response) => {
    response.writeHead(status).end('x');
  }).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
}

/**
 * Builds a server's process the test holds.
 * @returns The process, and what it says.
 */
function child() {
  const events = new EventEmitter();
  const output = new PassThrough();
  return { events, output };
}

const waits = { ready: 2000, every: 5 };

describe('addressIn', () => {
  test('finds the loopback address a server says it answers at, colours aside', () => {
    for (const [line, address] of [
      [
        '  ➜  Local:   \u001B[36mhttp://localhost:\u001B[1m4173\u001B[22m/\u001B[39m',
        'http://localhost:4173',
      ],
      ['- Local: http://localhost:3000', 'http://localhost:3000'],
      ['listening on http://0.0.0.0:8080', 'http://localhost:8080'],
      ['listening on http://[::]:8081/', 'http://localhost:8081'],
      ['Server: http://127.0.0.1:9/app', 'http://localhost:9'],
      ['listening on port 3000', undefined],
      ['docs at https://example.com:80', undefined],
    ] as const)
      expect(addressIn(line)).toBe(address);
  });
});

describe('ready', () => {
  test('is the address it was given, once that answers', async () => {
    const { events, output } = child();
    const port = await answering(200);
    expect(await ready(events, output, port, waits)).toBe(`http://localhost:${port}`);
  });

  test('is the address it says, when it picks its own', async () => {
    const { events, output } = child();
    const port = await answering(302);
    output.write(`Local: http://local`);
    output.write(`host:${port}/\n`);
    expect(await ready(events, output, 1, waits)).toBe(`http://localhost:${port}`);
  });

  test('is one that answers that a page is missing, and not one that fails', async () => {
    const missing = child();
    const port = await answering(404);
    expect(await ready(missing.events, missing.output, port, waits)).toBeDefined();
    const broken = child();
    const failing = await answering(500);
    expect(
      await ready(broken.events, broken.output, failing, { ready: 60, every: 5 }),
    ).toBeUndefined();
  });

  test('is none when it ends, or is not ready in time', async () => {
    const ended = child();
    const waiting = ready(ended.events, ended.output, 1, waits);
    const started = Date.now();
    ended.events.emit('close');
    expect(await waiting).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(waits.ready / 2);
    const slow = child();
    expect(await ready(slow.events, slow.output, 1, { ready: 30, every: 5 })).toBeUndefined();
  });
});
