import { afterAll, describe, expect, test } from 'bun:test';
import { registryTunnelOf, startTunnel } from '../../src/proxy/tunnel';

const echo = Bun.listen({
  hostname: '127.0.0.1',
  port: 0,
  socket: { data: (socket, chunk) => void socket.write(chunk) },
});
const registryTunnel = registryTunnelOf([
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'static.crates.io',
  'sum.golang.org',
]);
const toEcho = { ...registryTunnel, dial: () => ({ hostname: '127.0.0.1', port: echo.port }) };
const tunnels = [
  startTunnel(toEcho, 0),
  startTunnel({ ...toEcho, maxTunnels: 1 }, 0),
  startTunnel({ ...toEcho, idleSeconds: 1 }, 0),
  startTunnel({ ...registryTunnel, dial: () => ({ hostname: '127.0.0.1', port: 1 }) }, 0),
  startTunnel(
    {
      ...registryTunnelOf(['packages.example.com']),
      dial: (host) => ({
        hostname: '127.0.0.1',
        port: host === 'packages.example.com' ? echo.port : 1,
      }),
    },
    0,
  ),
];

afterAll(() => {
  for (const tunnel of tunnels) tunnel.stop(true);
  echo.stop(true);
});

/**
 * Sends bytes to a tunnel and reads its answer until it matches or the tunnel closes.
 * @param index Which test tunnel.
 * @param writes What to send, in order.
 * @param until When the answer is complete.
 * @param keep True to leave the connection open.
 * @returns The answer.
 */
async function talk(
  index: number,
  writes: readonly string[],
  until: (text: string) => boolean,
  keep = false,
): Promise<string> {
  const answer = Promise.withResolvers<string>();
  const seen = { text: '' };
  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port: tunnels[index]?.port ?? 0,
    socket: {
      data(_socket, chunk) {
        seen.text += chunk.toString();
        if (until(seen.text)) answer.resolve(seen.text);
      },
      close: () => answer.resolve(seen.text),
    },
  });
  for (const bytes of writes) socket.write(bytes);
  const text = await answer.promise;
  if (!keep) socket.end();
  return text;
}

/**
 * Sends a request head and reads the refusal's status line and catalog code.
 * @param index Which test tunnel.
 * @param line The request line.
 * @returns The status line and the code.
 */
async function refusal(index: number, line: string): Promise<readonly [string, string]> {
  const text = await talk(index, [`${line}\r\nHost: x\r\n\r\n`], () => false);
  const [head = '', body = '{}'] = text.split('\r\n\r\n');
  const parsed: unknown = JSON.parse(body);
  const code = typeof parsed === 'object' && parsed !== null && 'code' in parsed ? parsed.code : '';
  return [head.split('\r\n')[0] ?? '', String(code)];
}

const connect = (target: string): string => `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`;
const established = 'HTTP/1.1 200 Connection Established\r\n\r\n';

describe('startTunnel', () => {
  test('tunnels CONNECT to an allowed registry on 443, both ways', async () => {
    const text = await talk(0, [connect('registry.npmjs.org:443'), 'hello'], (seen) =>
      seen.endsWith('hello'),
    );
    expect(text).toBe(`${established}hello`);
  });

  test('tunnels to the registry Yarn 2 and later use by default', async () => {
    const text = await talk(0, [connect('registry.yarnpkg.com:443'), 'yarn'], (seen) =>
      seen.endsWith('yarn'),
    );
    expect(text).toBe(`${established}yarn`);
  });

  test('refuses another host, another port and plain HTTP with a catalog code', async () => {
    expect([
      await refusal(0, 'CONNECT example.com:443 HTTP/1.1'),
      await refusal(0, 'CONNECT registry.npmjs.org:80 HTTP/1.1'),
      await refusal(0, 'GET http://registry.npmjs.org/ HTTP/1.1'),
    ]).toEqual([
      ['HTTP/1.1 403 Forbidden', 'error_tunnel_refused'],
      ['HTTP/1.1 403 Forbidden', 'error_tunnel_refused'],
      ['HTTP/1.1 403 Forbidden', 'error_tunnel_refused'],
    ]);
  });

  test('a workspace that names its registries reaches those, on 443, and no other', async () => {
    const text = await talk(4, [connect('packages.example.com:443'), 'own'], (seen) =>
      seen.endsWith('own'),
    );
    expect(text).toBe(`${established}own`);
    expect(await refusal(4, 'CONNECT registry.npmjs.org:443 HTTP/1.1')).toEqual([
      'HTTP/1.1 403 Forbidden',
      'error_tunnel_refused',
    ]);
  });

  test('refuses a tunnel past the cap while another is open', async () => {
    await talk(1, [connect('pypi.org:443')], (seen) => seen === established, true);
    expect(await refusal(1, 'CONNECT pypi.org:443 HTTP/1.1')).toEqual([
      'HTTP/1.1 429 Too Many Requests',
      'error_tunnel_busy',
    ]);
  });

  test('closes a tunnel that stays quiet past the idle time', async () => {
    expect(await talk(2, [connect('sum.golang.org:443')], () => false)).toBe(established);
  });

  test('answers 502 when the registry cannot be reached', async () => {
    expect(await refusal(3, 'CONNECT static.crates.io:443 HTTP/1.1')).toEqual([
      'HTTP/1.1 502 Bad Gateway',
      'error_tunnel_unreachable',
    ]);
  });
});
