import { describeThrown, fromPromise, problem, type Problem } from '@edgar/core';
import type { Socket, SocketHandler, TCPSocketListener } from 'bun';
import { errors } from '../error';

/** The package registries a session or check may reach, on 443 only (owner decision D108). */
export const registryHosts = [
  'proxy.golang.org',
  'sum.golang.org',
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'index.crates.io',
  'static.crates.io',
] as const;

/** Where a tunnel to an allowed host connects: the host itself on 443, or a stand-in in tests. */
export type Dial = (host: string) => { readonly hostname: string; readonly port: number };

/** What the registry tunnel is wired to. */
export interface TunnelOptions {
  readonly hosts: ReadonlySet<string>;
  readonly idleSeconds: number;
  readonly maxTunnels: number;
  readonly dial: Dial;
}

/** The tunnel every session gets: the registries, a minute of idle time, and 64 tunnels at once. */
export const registryTunnel: TunnelOptions = {
  hosts: new Set(registryHosts),
  idleSeconds: 60,
  maxTunnels: 64,
  dial: (host) => ({ hostname: host, port: 443 }),
};

/** The largest request head read before it is refused; a CONNECT head is a few hundred bytes. */
const headLimit = 8192;

/** The most bytes held for one slow side before its tunnel closes. */
const queueLimit = 4_194_304;

/** The status lines a refusal may carry. */
const statusLines = {
  400: 'Bad Request',
  403: 'Forbidden',
  429: 'Too Many Requests',
  502: 'Bad Gateway',
} as const;

/** A refusal's status. */
type Status = keyof typeof statusLines;

/** One side of a tunnel: its socket once open, the bytes it has not taken yet, and whether it ends once they are written. */
interface Side {
  socket: Socket<Tunnel> | undefined;
  readonly queue: Uint8Array[];
  queued: number;
  ending: boolean;
}

/** One client connection: its request head until it is read, then the two sides of its tunnel; `counted` once it holds a tunnel slot. */
interface Tunnel {
  head: Buffer;
  readonly client: Side;
  readonly upstream: Side;
  counted: boolean;
  closed: boolean;
}

/** The tunnels a listener holds open; one writer, that listener's handlers. */
interface Active {
  count: number;
}

/**
 * Builds an empty side.
 * @param socket Its socket, if open.
 * @returns The side.
 */
function sideOf(socket: Socket<Tunnel> | undefined): Side {
  return { socket, queue: [], queued: 0, ending: false };
}

/**
 * Holds bytes for a side until its socket takes them.
 * @param side The side.
 * @param chunk The bytes.
 * @returns False when the side now holds more than the limit.
 */
function hold(side: Side, chunk: Uint8Array): boolean {
  side.queue.push(chunk);
  side.queued += chunk.byteLength;
  return side.queued <= queueLimit;
}

/**
 * Writes bytes to a side, holding what its socket does not take until it drains.
 * @param side The side.
 * @param chunk The bytes.
 * @returns False when the side holds more than the limit.
 */
function send(side: Side, chunk: Uint8Array): boolean {
  if (side.socket === undefined || side.queue.length > 0) return hold(side, chunk);
  const written = Math.max(0, side.socket.write(chunk));
  return written === chunk.byteLength || hold(side, chunk.subarray(written));
}

/**
 * Writes what a side holds, as far as its socket takes it, and ends the side once it is empty and ending.
 * @param side The side.
 * @returns Nothing.
 */
function flush(side: Side): void {
  const socket = side.socket;
  if (socket === undefined) return;
  for (let chunk = side.queue.shift(); chunk !== undefined; chunk = side.queue.shift()) {
    const written = Math.max(0, socket.write(chunk));
    side.queued -= written;
    if (written < chunk.byteLength) {
      side.queue.unshift(chunk.subarray(written));
      return;
    }
  }
  if (side.ending) socket.end();
}

/**
 * Closes a tunnel once: each side ends after what it holds is written, and the tunnel's slot is freed.
 * @param tunnel The tunnel.
 * @param active The listener's open tunnels.
 * @returns Nothing.
 */
function close(tunnel: Tunnel, active: Active): void {
  if (tunnel.closed) return;
  tunnel.closed = true;
  if (tunnel.counted) active.count -= 1;
  for (const side of [tunnel.client, tunnel.upstream]) {
    side.ending = true;
    flush(side);
  }
}

/**
 * Answers a refused request with its status and catalog problem, then closes the connection.
 * @param tunnel The connection.
 * @param status The status.
 * @param failure The problem.
 * @param active The listener's open tunnels.
 * @returns Nothing.
 */
function refuse(tunnel: Tunnel, status: Status, failure: Problem, active: Active): void {
  const body = JSON.stringify({ code: failure.code, message: failure.message, fix: failure.fix });
  const head = `HTTP/1.1 ${status} ${statusLines[status]}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n`;
  send(tunnel.client, Buffer.from(head + body));
  close(tunnel, active);
}

/**
 * Reads a request line: only CONNECT to an allowed host on 443 passes, while the listener has a free slot.
 * @param options The tunnel options.
 * @param line The request line.
 * @param active The listener's open tunnels.
 * @returns The host, or the status and problem of the refusal.
 */
function admit(
  options: TunnelOptions,
  line: string,
  active: Active,
): { readonly host: string } | { readonly status: Status; readonly failure: Problem } {
  const refused = (status: Status, reason: string) => ({
    status,
    failure: problem(errors, 'error_tunnel_refused', { reason }),
  });
  const request = /^([A-Z]+) (\S+) HTTP\/1\.[01]$/.exec(line);
  if (request === null) return refused(400, 'the request line is not HTTP/1.1');
  if (request[1] !== 'CONNECT') return refused(403, `${request[1]} is not CONNECT`);
  const target = /^([A-Za-z0-9.-]+):(\d+)$/.exec(request[2] ?? '');
  if (target === null) return refused(403, 'the target is not host:port');
  const host = (target[1] ?? '').toLowerCase();
  if (target[2] !== '443') return refused(403, `port ${target[2]} is not 443`);
  if (!options.hosts.has(host)) return refused(403, `${host} is not a package registry`);
  if (active.count >= options.maxTunnels)
    return {
      status: 429,
      failure: problem(errors, 'error_tunnel_busy', { limit: options.maxTunnels }),
    };
  return { host };
}

/**
 * Builds the handlers of an upstream connection: it answers the client 200 when it opens, and relays both ways.
 * @param options The tunnel options.
 * @param active The listener's open tunnels.
 * @returns The handlers.
 */
function upstreamHandlers(options: TunnelOptions, active: Active): SocketHandler<Tunnel> {
  return {
    open(socket) {
      const tunnel = socket.data;
      tunnel.upstream.socket = socket;
      socket.timeout(options.idleSeconds);
      if (tunnel.closed) {
        socket.end();
        return;
      }
      send(tunnel.client, Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n'));
      flush(tunnel.upstream);
    },
    data(socket, chunk) {
      if (!send(socket.data.client, chunk)) close(socket.data, active);
    },
    drain: (socket) => flush(socket.data.upstream),
    close: (socket) => close(socket.data, active),
    timeout: (socket) => close(socket.data, active),
    error: (socket) => close(socket.data, active),
  };
}

/**
 * Opens the upstream connection of an admitted tunnel; a host that cannot be reached is answered 502.
 * @param options The tunnel options.
 * @param tunnel The tunnel.
 * @param host The allowed host.
 * @param active The listener's open tunnels.
 * @returns Once connected or refused.
 */
async function dial(options: TunnelOptions, tunnel: Tunnel, host: string, active: Active) {
  const target = options.dial(host);
  const socket = upstreamHandlers(options, active);
  const opened = await fromPromise(
    () => Bun.connect<Tunnel>({ ...target, data: tunnel, socket }),
    describeThrown,
  );
  if (!opened.ok)
    refuse(
      tunnel,
      502,
      problem(errors, 'error_tunnel_unreachable', { host, reason: opened.error }),
      active,
    );
}

/**
 * Reads a client's bytes: the request head until it ends, then the tunnel's traffic to the upstream.
 * @param options The tunnel options.
 * @param tunnel The client's tunnel.
 * @param chunk The bytes.
 * @param active The listener's open tunnels.
 * @returns Nothing.
 */
function fromClient(options: TunnelOptions, tunnel: Tunnel, chunk: Buffer, active: Active): void {
  if (tunnel.closed) return;
  if (tunnel.counted) {
    if (!send(tunnel.upstream, chunk)) close(tunnel, active);
    return;
  }
  const head = Buffer.concat([tunnel.head, chunk]);
  const end = head.indexOf('\r\n\r\n');
  if (end < 0 && head.byteLength > headLimit)
    return refuse(
      tunnel,
      400,
      problem(errors, 'error_tunnel_refused', {
        reason: `the request head is over ${headLimit} bytes`,
      }),
      active,
    );
  tunnel.head = head;
  if (end < 0) return;
  const verdict = admit(options, head.subarray(0, head.indexOf('\r\n')).toString('latin1'), active);
  if ('status' in verdict) return refuse(tunnel, verdict.status, verdict.failure, active);
  tunnel.counted = true;
  active.count += 1;
  const rest = head.subarray(end + 4);
  if (rest.byteLength > 0) hold(tunnel.upstream, rest);
  void dial(options, tunnel, verdict.host, active);
}

/**
 * Starts the registry tunnel on loopback: an HTTPS CONNECT proxy to the allowed hosts on 443 only; anything else is answered with a catalog code and closed, a quiet connection closes after the idle time, and past the cap a tunnel is refused.
 * @param options The tunnel options.
 * @param port The port, or 0 for any free one.
 * @returns The listener; stop it to close the port.
 */
export function startTunnel(options: TunnelOptions, port: number): TCPSocketListener<Tunnel> {
  const active: Active = { count: 0 };
  return Bun.listen<Tunnel>({
    hostname: '127.0.0.1',
    port,
    socket: {
      open(socket) {
        socket.data = {
          head: Buffer.alloc(0),
          client: sideOf(socket),
          upstream: sideOf(undefined),
          counted: false,
          closed: false,
        };
        socket.timeout(options.idleSeconds);
      },
      data: (socket, chunk) => fromClient(options, socket.data, chunk, active),
      drain: (socket) => flush(socket.data.client),
      close: (socket) => close(socket.data, active),
      timeout: (socket) => close(socket.data, active),
      error: (socket) => close(socket.data, active),
    },
  });
}
