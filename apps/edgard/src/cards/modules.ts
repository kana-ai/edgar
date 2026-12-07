import { describeThrown, err, fromPromise, ok, problem, type Result } from '@edgar/core';
import { dirname, join } from 'node:path';
import { errors } from '../error';
import type { Logger } from '../process/logger';
import type { HostEffects } from '../sessions/host';
import { goModCache, hostGoEnvironment } from './toolchains';

/** The Go proxy the host fetches modules and version lists from. */
const goProxy = 'https://proxy.golang.org';

/** The most host fetches at once; a session asking for more waits its turn. */
const fetchLimit = 4;

/** A module path as the Go proxy protocol writes it, capitals escaped as `!` and the letter: a host name with a dot, then path elements. */
const escapedModule = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+(\/[a-z0-9._~!-]+)*$/;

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
  | { readonly kind: 'query'; readonly path: string }
  | {
      readonly kind: 'file';
      readonly escaped: string;
      readonly module: string;
      readonly escapedVersion: string;
      readonly version: string;
      readonly extension: Extension;
    };

/** What the Go module server is built from: the toolchain cache, the host command runner, the request the Go proxy is asked with, and the logger. */
export interface GoModuleContext {
  readonly cacheRoot: string;
  readonly read: HostEffects['read'];
  readonly upstream: (url: string) => Promise<Response>;
  readonly logger: Logger;
}

/**
 * Reads a module path or version from the Go proxy protocol's escaped form.
 * @param escaped The escaped text.
 * @returns The text with each `!` and letter back to the capital.
 */
function unescape(escaped: string): string {
  return escaped.replace(/!([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/**
 * Parses a request path under `go/` of the module server: a version list or the latest version of a module, or the info, go.mod or zip of one exact version; anything else, such as a checksum database path, is not answered.
 * @param path The path after `/modules/`.
 * @returns The request, or undefined.
 */
function moduleRequest(path: string): ModuleRequest | undefined {
  const found = /^go\/(.+?)\/(@v\/list|@latest|@v\/([^/]+)\.(info|mod|zip))$/.exec(path);
  const escaped = found?.[1] ?? '';
  const sane =
    escapedModule.test(escaped) && !escaped.split('/').some((part) => /^\.+$/.test(part));
  if (found === null || !sane) return undefined;
  const [, , tail, escapedVersion, named] = found;
  if (escapedVersion === undefined) return { kind: 'query', path: `${escaped}/${tail ?? ''}` };
  const version = unescape(escapedVersion);
  const extension = extensions.find((candidate) => candidate === named);
  if (!exactVersion.test(version) || extension === undefined) return undefined;
  return { kind: 'file', escaped, module: unescape(escaped), escapedVersion, version, extension };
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
 * Answers a module server request with a catalog problem as plain text, which go prints after the status.
 * @param status The status.
 * @param module The module and version asked for.
 * @param reason Why it was not fetched.
 * @returns The response.
 */
function notFetched(status: 404 | 502, module: string, reason: string): Response {
  const failure = problem(errors, 'error_go_module_not_fetched', { module, reason });
  return new Response(`${failure.code}: ${failure.message}`, { status });
}

/**
 * Relays a version query to the Go proxy: its list or latest version, and a not found as not found; any other answer is a bad gateway.
 * @param context The module server's context.
 * @param path The escaped module path and query.
 * @returns The response.
 */
async function relay(context: GoModuleContext, path: string): Promise<Response> {
  const answered = await fromPromise(async () => {
    const response = await context.upstream(`${goProxy}/${path}`);
    return { status: response.status, text: await response.text() };
  }, describeThrown);
  if (!answered.ok) return notFetched(502, path, answered.error);
  const { status, text } = answered.value;
  if (status === 200 || status === 404 || status === 410) return new Response(text, { status });
  return notFetched(502, path, `the Go proxy answered ${status}`);
}

/**
 * Fetches one module version into the shared module cache with the host's go, through the Go proxy and checked against its checksum database, as project setup fetches a checkout's modules.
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
  const fetched = await context.read(
    [go, '-C', context.cacheRoot, 'mod', 'download', wanted],
    environment,
  );
  if (!fetched.ok) {
    context.logger.log('info', 'go module not fetched', { module: wanted, reason: fetched.error });
    return fetched;
  }
  context.logger.log('info', 'go module fetched', { module: wanted });
  return ok(undefined);
}

/**
 * Builds the Go module server sessions name in GOPROXY: their go reads the module cache edgard fills and asks this server only for what it lacks. A file of an exact version is fetched on the host into that cache, once however many ask at the same time and at most four fetches at once, then served from it, so the session's go finds the version in its cache, checks it against go.sum and the checksum database, and needs no network but loopback and the registry tunnel; version lists and the latest version are relayed from the Go proxy. Nothing else is answered: a checksum database path is not found, so go asks the database itself through the tunnel.
 * @param context The toolchain cache, the host command runner, the Go proxy request and the logger.
 * @returns The handler of a path after `/modules/`.
 */
export function goModuleServer(context: GoModuleContext): (path: string) => Promise<Response> {
  const fetching = new Map<string, Promise<Result<void, string>>>();
  const waiting: (() => void)[] = [];
  let running = 0;
  const limited = async (work: () => Promise<Result<void, string>>) => {
    if (running < fetchLimit) running += 1;
    else
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    return work().finally(() => {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    });
  };
  return async (path) => {
    const request = moduleRequest(path);
    if (request === undefined) return new Response('not a Go module proxy path', { status: 404 });
    if (request.kind === 'query') return relay(context, request.path);
    const wanted = `${request.module}@${request.version}`;
    const shared = fetching.get(wanted) ?? limited(() => fetchVersion(context, wanted));
    fetching.set(wanted, shared);
    const fetched = await shared;
    fetching.delete(wanted);
    if (!fetched.ok) return notFetched(404, wanted, fetched.error);
    const folder = join(goModCache(context.cacheRoot), 'cache', 'download', request.escaped, '@v');
    const file = Bun.file(join(folder, `${request.escapedVersion}.${request.extension}`));
    if (!(await file.exists())) return notFetched(404, wanted, 'go left no such file in the cache');
    return new Response(file, { headers: { 'content-type': types[request.extension] } });
  };
}
