import {
  describeThrown,
  err,
  fromThrowing,
  ok,
  problem,
  type Problem,
  type Result,
} from '@edgar/core';
import type { Check } from '@edgar/doctor';
import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { errors } from '../error';
import { refusedAnswer, respond } from './answer';
import { health } from './health';

/** Answers one request from one client address. */
type Endpoint = (request: Request, address: string) => Promise<Response>;

/** Where edgard listens, the checks `/health` runs, and the API, tool and public image endpoints when this process serves them. */
export interface ServerOptions {
  readonly hostname: string;
  readonly port: number;
  readonly checks: () => Promise<readonly Check[]>;
  readonly api?: Endpoint;
  readonly mcp?: Endpoint;
  readonly pub?: Endpoint;
  readonly oauth?: Endpoint;
  readonly fatal: (thrown: unknown) => void;
}

/**
 * Starts the HTTP server: `GET /health`, the API under `/v1/` and the tools on `/mcp` when given (`unavailable` when not), `GET /pub/<name>` with no sign-in when given, the OAuth metadata under `/.well-known/` and its endpoints under `/oauth/` when given, and a JSON 404 for anything else.
 * A request that throws is a bug: it answers a bare 500 and goes to `fatal`, which logs and exits, never a page with the stack.
 * @param options Where to listen, what to check and what to serve.
 * @returns The running server.
 */
export function startServer(options: ServerOptions): ReturnType<typeof Bun.serve> {
  const { api, mcp, pub, oauth } = options;
  const missing = () => Response.json({ code: 'error_route_not_found' }, { status: 404 });
  const unserved = () =>
    respond(refusedAnswer('unavailable', 'This Edgar process does not serve this endpoint.'));
  return Bun.serve({
    hostname: options.hostname,
    port: options.port,
    maxRequestBodySize: 1024 * 1024,
    development: false,
    error: (thrown) => {
      options.fatal(thrown);
      return Response.json({ code: 'error_internal' }, { status: 500 });
    },
    routes: {
      '/health': { GET: () => health(options.checks) },
      '/v1/*': (request, server) =>
        api === undefined ? unserved() : api(request, server.requestIP(request)?.address ?? ''),
      '/mcp': (request, server) =>
        mcp === undefined ? unserved() : mcp(request, server.requestIP(request)?.address ?? ''),
      '/.well-known/*': (request, server) =>
        oauth === undefined ? missing() : oauth(request, server.requestIP(request)?.address ?? ''),
      '/oauth/*': (request, server) =>
        oauth === undefined ? missing() : oauth(request, server.requestIP(request)?.address ?? ''),
      '/pub/*': {
        GET: (request, server) =>
          pub === undefined ? missing() : pub(request, server.requestIP(request)?.address ?? ''),
      },
    },
    fetch: missing,
  });
}

/** The local socket: its path, the local endpoints, and where a throw goes. */
export interface SocketOptions {
  readonly path: string;
  readonly api: Endpoint;
  readonly mcp: Endpoint;
  readonly fatal: (thrown: unknown) => void;
}

/** A listening Bun server. */
type Server = ReturnType<typeof Bun.serve>;

/**
 * Makes the socket's folder 0700 when it is new, else checks that it is a plain folder of this user that nobody else can enter; an existing folder is never chmodded.
 * @param folder The folder.
 * @returns Why the folder is refused, or undefined.
 */
function folderProblem(folder: string): string | undefined {
  if (mkdirSync(folder, { recursive: true, mode: 0o700 }) !== undefined) {
    chmodSync(folder, 0o700);
    return undefined;
  }
  const found = lstatSync(folder);
  if (!found.isDirectory()) return `${folder} is not a plain folder`;
  if (found.uid !== process.getuid?.()) return `${folder} belongs to another user`;
  if ((found.mode & 0o077) !== 0) {
    return `${folder} is open to other users (mode ${(found.mode & 0o777).toString(8)})`;
  }
  return undefined;
}

/**
 * Removes a socket left by a stopped process; any other file at the path is refused, never deleted.
 * shortcut: a live socket of a second edgard is removed too, since one API process serves a workspace; check liveness if several ever share a path.
 * @param path The socket path.
 * @returns Why the path is refused, or undefined.
 */
function staleProblem(path: string): string | undefined {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found === undefined) return undefined;
  if (!found.isSocket()) return `${path} is a file that is not a socket`;
  rmSync(path);
  return undefined;
}

/**
 * Listens on the socket with the local endpoints, then makes it 0600.
 * @param options The path, the local endpoints and the fatal handler.
 * @returns The server.
 */
function listen(options: SocketOptions): Server {
  const server = Bun.serve({
    unix: options.path,
    development: false,
    routes: {
      '/v1/*': (request) => options.api(request, 'local'),
      '/mcp': (request) => options.mcp(request, 'local'),
    },
    fetch: () => Response.json({ code: 'error_route_not_found' }, { status: 404 }),
    error: (thrown) => {
      options.fatal(thrown);
      return Response.json({ code: 'error_internal' }, { status: 500 });
    },
  });
  chmodSync(options.path, 0o600);
  return server;
}

/**
 * Opens the local socket for the CLI on Edgar's own machine, so only the service user reaches the local principal: a new folder is made 0700, an existing one must already be private, a stale socket is removed and any other file is refused.
 * @param options The path, the local endpoints and the fatal handler.
 * @returns The listening server, or `error_socket_unavailable`.
 */
export function startSocket(options: SocketOptions): Result<Server, Problem> {
  const opened = fromThrowing((): Result<Server, string> => {
    const refused = folderProblem(dirname(options.path)) ?? staleProblem(options.path);
    return refused === undefined ? ok(listen(options)) : err(refused);
  }, describeThrown);
  const result = opened.ok ? opened.value : opened;
  return result.ok
    ? ok(result.value)
    : err(
        problem(errors, 'error_socket_unavailable', { path: options.path, reason: result.error }),
      );
}
