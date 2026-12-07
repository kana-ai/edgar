import { describeThrown, err, fromPromise, ok, problem, type Result } from '@edgar/core';
import type { ModuleCall } from '@edgar/runtime';
import { dirname, join } from 'node:path';
import { errors } from '../error';
import type { Logger } from '../process/logger';
import type { HostEffects } from '../sessions/host';
import {
  goModCache,
  hostGoEnvironment,
  mirroredModules,
  unescapePath,
  type Mirror,
} from './toolchains';

/** The Go proxy the host fetches modules and version queries from. */
const goProxy = 'https://proxy.golang.org';

/** The most host fetches at once. */
const fetchLimit = 4;

/** The most fetches waiting for a turn; past it a request is answered busy. */
const queueLimit = 64;

/** The most fetches one session may start. */
const sessionLimit = 200;

/** How long a request waits for its fetch by default: under the 255 seconds a quiet connection to the proxy stays open. */
const waitLimit = 200_000;

/** A module path as the Go proxy protocol writes it, capitals escaped as `!` and the letter: a host name with a dot, then path elements. */
const escapedModule = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+(\/[a-z0-9._~!-]+)*$/;

/** A version as the Go proxy protocol writes it, capitals escaped. */
const escapedVersion = /^[a-z0-9._+~!-]{1,128}$/;

/** An exact semantic version, as `go get module@version` names one, pseudo-versions and `+incompatible` included. */
const exactVersion = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+incompatible)?$/;

/** The content type each file of a module version is served with. */
const types = {
  info: 'application/json',
  mod: 'text/plain; charset=utf-8',
  zip: 'application/zip',
} as const;

/** A file of a module version. */
type Extension = keyof typeof types;

/** The files of a module version, as the protocol names them. */
const extensions = ['info', 'mod', 'zip'] as const satisfies readonly Extension[];

/** A request the module server answers: a version query relayed to the Go proxy, or one file of an exact module version. */
type ModuleRequest =
  | { readonly kind: 'query'; readonly module: string; readonly path: string }
  | {
      readonly kind: 'file';
      readonly escaped: string;
      readonly module: string;
      readonly escapedVersion: string;
      readonly version: string;
      readonly extension: Extension;
    };

/** Why a request got no file: the status go reads and the reason it prints. */
interface Unserved {
  readonly status: 404 | 429 | 503;
  readonly reason: string;
}

/** What the Go module server is built from: the toolchain cache, the workspace mirrors whose modules it never asks for, with the module paths their go.mod files declare, the host command runner, the request the Go proxy is asked with, the logger, and how long a request waits for its fetch. */
export interface GoModuleContext {
  readonly cacheRoot: string;
  readonly mirrors: () => Promise<readonly Mirror[]>;
  readonly read: HostEffects['read'];
  readonly upstream: (url: string) => Promise<Response>;
  readonly logger: Logger;
  readonly waitMilliseconds?: number;
}

/** The server's fetches: those started, by version, the requests waiting for a turn, how many run, and how many each session started; one writer, the server's handler. */
interface Fetches {
  readonly started: Map<string, Promise<Result<void, string>>>;
  readonly waiting: (() => void)[];
  readonly bySession: Map<string, number>;
  running: number;
}

/**
 * Parses a request path under `go/` of the module server: a version list or the latest version of a module, the info of a version query such as a branch or a commit, or the info, go.mod or zip of one exact version; anything else, such as a checksum database path, is not answered.
 * @param path The path after the session token.
 * @returns The request, or undefined.
 */
function moduleRequest(path: string): ModuleRequest | undefined {
  const found = /^go\/(.+?)\/(@v\/list|@latest|@v\/([^/]+)\.(info|mod|zip))$/.exec(path);
  const escaped = found?.[1] ?? '';
  const sane =
    escapedModule.test(escaped) && !escaped.split('/').some((part) => /^\.+$/.test(part));
  if (found === null || !sane) return undefined;
  const [, , tail = '', rawVersion, named] = found;
  const module = unescapePath(escaped);
  if (rawVersion === undefined) return { kind: 'query', module, path: `${escaped}/${tail}` };
  const version = unescapePath(rawVersion);
  const extension = extensions.find((candidate) => candidate === named);
  if (!escapedVersion.test(rawVersion) || extension === undefined) return undefined;
  if (exactVersion.test(version))
    return { kind: 'file', escaped, module, escapedVersion: rawVersion, version, extension };
  return extension === 'info' ? { kind: 'query', module, path: `${escaped}/${tail}` } : undefined;
}

/**
 * Finds the newest go mise installed in the toolchain cache.
 * @param cacheRoot The toolchain cache.
 * @returns The path of its go, or undefined when none is installed yet.
 */
async function newestGo(cacheRoot: string): Promise<string | undefined> {
  const installs = join(cacheRoot, 'mise', 'data', 'installs', 'go');
  const found = await fromPromise(
    () => Array.fromAsync(new Bun.Glob('*/bin/go').scan({ cwd: installs, onlyFiles: true })),
    describeThrown,
  );
  const paths = found.ok ? found.value : [];
  const newest = paths.toSorted((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  return newest === undefined ? undefined : join(installs, newest);
}

/**
 * Answers with a catalog problem as plain text, which go prints after the status.
 * @param code The problem's code.
 * @param status The status.
 * @param values The problem's placeholders.
 * @returns The response.
 */
function answer(
  code: 'error_go_module_not_fetched' | 'error_go_module_server_busy',
  status: number,
  values: { readonly module: string; readonly reason: string },
): Response {
  const failure = problem(errors, code, values);
  return new Response(`${failure.code}: ${failure.message}`, { status });
}

/**
 * Relays a version query to the Go proxy: its list, latest version or version info, and a not found as not found; any other answer is a bad gateway.
 * @param context The module server's context.
 * @param path The escaped module path and query.
 * @returns The response.
 */
async function relay(context: GoModuleContext, path: string): Promise<Response> {
  const answered = await fromPromise(async () => {
    const response = await context.upstream(`${goProxy}/${path}`);
    return { status: response.status, text: await response.text() };
  }, describeThrown);
  if (!answered.ok)
    return answer('error_go_module_not_fetched', 502, { module: path, reason: answered.error });
  const { status, text } = answered.value;
  if (status === 200 || status === 404 || status === 410) return new Response(text, { status });
  return answer('error_go_module_not_fetched', 502, {
    module: path,
    reason: `the Go proxy answered ${status}`,
  });
}

/**
 * Fetches one module version into the shared module cache with the host's go, through the Go proxy and checked against its checksum database: the whole version, its go.mod and its zip, whichever file was asked for, so the cache never holds a go.mod without its zip, which a session's go could not complete on the read-only cache. A reason never names the cache's folder.
 * @param context The module server's context.
 * @param wanted The module and version, as `module@version`.
 * @returns Nothing once the version is in the cache, or why it is not.
 */
async function fetchVersion(
  context: GoModuleContext,
  wanted: string,
): Promise<Result<void, string>> {
  const go = await newestGo(context.cacheRoot);
  if (go === undefined) return err('no go is installed on the host yet');
  const environment = { ...hostGoEnvironment(context.cacheRoot, dirname(go)), GOWORK: 'off' };
  const argv = [go, '-C', context.cacheRoot, 'mod', 'download', wanted];
  const fetched = await context.read(argv, environment);
  if (!fetched.ok) {
    const reason = fetched.error.replaceAll(context.cacheRoot, '<cache>');
    context.logger.log('info', 'go module not fetched', { module: wanted, reason });
    return err(reason);
  }
  context.logger.log('info', 'go module fetched', { module: wanted });
  return ok(undefined);
}

/**
 * Waits for a turn among the running fetches, unless the queue is full or the client goes away first, which takes the request out of the queue.
 * @param fetches The server's fetches.
 * @param signal Aborts when the client goes away.
 * @returns Whether the request got a turn, or that the queue is full.
 */
function turn(fetches: Fetches, signal: AbortSignal): Promise<'ready' | 'gone'> | 'full' {
  if (fetches.running < fetchLimit) {
    fetches.running += 1;
    return Promise.resolve('ready');
  }
  if (fetches.waiting.length >= queueLimit) return 'full';
  if (signal.aborted) return Promise.resolve('gone');
  return new Promise((resolve) => {
    const ready = () => {
      signal.removeEventListener('abort', leave);
      resolve('ready');
    };
    const leave = () => {
      fetches.waiting.splice(fetches.waiting.indexOf(ready), 1);
      resolve('gone');
    };
    fetches.waiting.push(ready);
    signal.addEventListener('abort', leave, { once: true });
  });
}

/**
 * Hands a finished fetch's turn to the next request waiting, or frees it.
 * @param fetches The server's fetches.
 * @returns Nothing.
 */
function release(fetches: Fetches): void {
  const next = fetches.waiting.shift();
  if (next === undefined) fetches.running -= 1;
  else next();
}

/**
 * Waits for a fetch, at most the server's wait: a fetch that outlasts it goes on into the cache, and the request is told to ask again, before the proxy's idle limit would cut it.
 * @param context The module server's context.
 * @param fetch The fetch.
 * @returns Nothing once fetched, or why the request got no file.
 */
async function awaited(
  context: GoModuleContext,
  fetch: Promise<Result<void, string>>,
): Promise<Result<void, Unserved>> {
  const late: Unserved = { status: 404, reason: 'still fetching; run the go command again' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<Result<void, Unserved>>((resolve) => {
    timer = setTimeout(() => resolve(err(late)), context.waitMilliseconds ?? waitLimit);
  });
  const fetched = await Promise.race([fetch, wait]);
  clearTimeout(timer);
  if (fetched.ok) return ok(undefined);
  const { error } = fetched;
  return err(typeof error === 'string' ? { status: 404, reason: error } : error);
}

/**
 * Starts the fetch of a version for a session, or joins one already started: within the session's cap, at most four at once and 64 waiting, and never for a client that went away while it waited.
 * @param context The module server's context.
 * @param fetches The server's fetches.
 * @param wanted The module and version.
 * @param call The session and its client's signal.
 * @returns Nothing once fetched, or why the request got no file.
 */
async function fetched(
  context: GoModuleContext,
  fetches: Fetches,
  wanted: string,
  call: ModuleCall,
): Promise<Result<void, Unserved>> {
  const running = fetches.started.get(wanted);
  if (running !== undefined) return awaited(context, running);
  const count = fetches.bySession.get(call.sessionId) ?? 0;
  if (count >= sessionLimit)
    return err({ status: 429, reason: `this session started ${sessionLimit} fetches` });
  const given = turn(fetches, call.signal);
  if (given === 'full') return err({ status: 503, reason: `${queueLimit} fetches are waiting` });
  if ((await given) === 'gone') return err({ status: 503, reason: 'the client went away' });
  const joined = fetches.started.get(wanted);
  if (joined !== undefined) {
    release(fetches);
    return awaited(context, joined);
  }
  fetches.bySession.set(call.sessionId, count + 1);
  const fetch: Promise<Result<void, string>> = fetchVersion(context, wanted).finally(() => {
    release(fetches);
    if (fetches.started.get(wanted) === fetch) fetches.started.delete(wanted);
  });
  fetches.started.set(wanted, fetch);
  return awaited(context, fetch);
}

/**
 * Serves one file of an exact version once it is fetched.
 * @param context The module server's context.
 * @param fetches The server's fetches.
 * @param request The file asked for.
 * @param call The session and its client's signal.
 * @returns The file, or why there is none.
 */
async function served(
  context: GoModuleContext,
  fetches: Fetches,
  request: Extract<ModuleRequest, { kind: 'file' }>,
  call: ModuleCall,
): Promise<Response> {
  const wanted = `${request.module}@${request.version}`;
  const done = await fetched(context, fetches, wanted, call);
  if (!done.ok) {
    const { status, reason } = done.error;
    const code = status === 404 ? 'error_go_module_not_fetched' : 'error_go_module_server_busy';
    return answer(code, status, { module: wanted, reason });
  }
  const folder = join(goModCache(context.cacheRoot), 'cache', 'download', request.escaped, '@v');
  const file = Bun.file(join(folder, `${request.escapedVersion}.${request.extension}`));
  if (!(await file.exists()))
    return answer('error_go_module_not_fetched', 404, {
      module: wanted,
      reason: 'go left no such file in the cache',
    });
  return new Response(file, { headers: { 'content-type': types[request.extension] } });
}

/**
 * Builds the Go module server a session's GOPROXY names under its token: its go reads the module cache edgard fills and asks this server only for what it lacks. A file of an exact version is fetched on the host, as a whole version, into that cache, then served from it, so the session's go finds the version in its cache, checks it against go.sum and the checksum database, and needs no network but loopback and the registry tunnel; version lists, latest versions and other version queries are relayed from the Go proxy. A module a workspace mirror stands in for is private and never asked for, and nothing else is answered: a checksum database path is not found, so go asks the database itself through the tunnel.
 * shortcut: the count of fetches per session lives as long as the process, a few bytes a session; clear it as sessions end if a worker ever runs millions of sessions.
 * @param context The toolchain cache, the mirrors, the host command runner, the Go proxy request, the logger and the wait.
 * @returns The handler of a path after the session token.
 */
export function goModuleServer(
  context: GoModuleContext,
): (path: string, call: ModuleCall) => Promise<Response> {
  const fetches: Fetches = { started: new Map(), waiting: [], bySession: new Map(), running: 0 };
  return async (path, call) => {
    const request = moduleRequest(path);
    if (request === undefined) return new Response('not a Go module proxy path', { status: 404 });
    if (mirroredModules([request.module], await context.mirrors()).length > 0)
      return answer('error_go_module_not_fetched', 404, {
        module: request.module,
        reason: 'a workspace mirror stands in for this private module',
      });
    if (request.kind === 'query') return relay(context, request.path);
    return served(context, fetches, request, call);
  };
}
