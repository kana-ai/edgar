import { describeThrown, fromPromise, problem, type Problem } from '@edgar/core';
import { errors } from '../error';
import { vendorExcerpt } from '../port/failure';
import type { Usage } from '../port/types';
import type { Authorized, CredentialStore } from './credentials';
import { checkBody } from './request';
import type { ModelProvider } from '../port/provider';
import { usageMeter, type UsageMeter } from './usage';

/** One allow-listed upstream, a model provider: requests under `prefix` may make only its calls, are signed and sent where it says, and their answers' usage is read with its fold. */
export type ProxyRoute = Pick<ModelProvider, 'prefix' | 'host' | 'usage' | 'calls' | 'outgoing'>;

/** The session a token stands for, as the proxy needs it. */
export interface ProxySession {
  readonly sessionId: string;
  readonly model: string;
  readonly ended: boolean;
  readonly sessionCapMicroUsd: number | null;
  readonly runCapMicroUsd: number | null;
}

/** Committed spend of a session, its delegations included, and of its run. */
export interface Spend {
  readonly session: number;
  readonly run: number;
}

/** What the proxy is wired to. */
export interface ProxyOptions {
  readonly routes: readonly ProxyRoute[];
  readonly sessionOf: (token: string) => ProxySession | undefined;
  readonly spendOf: (session: ProxySession) => Promise<Spend>;
  readonly credentials: CredentialStore;
  /** A session's own store, such as one that rotates member credentials; without it every session uses `credentials`. */
  readonly credentialsOf?: (session: ProxySession) => CredentialStore;
  readonly upstream: (url: string, init: RequestInit) => Promise<Response>;
  readonly priced: (model: string) => boolean;
  readonly record: (session: ProxySession, requestKey: string, usage: Usage) => Promise<void>;
  readonly lost: (requestKey: string, reason: string) => void;
  /** Told of each request the proxy refuses, and of each one its provider answers with an error. */
  readonly refused?: (session: ProxySession, refusal: Problem) => void;
  readonly bodyLimit: number;
  /** Answers a GET under `/modules/<module token>/`, such as the Go module server; without it those requests are refused like any other. */
  readonly modules?: ModuleServer;
}

/** The module server: the session a module token stands for, a token of its own and never a model token, and the answer to a path after it. */
export interface ModuleServer {
  readonly sessionOf: (token: string) => ProxySession | undefined;
  readonly serve: (path: string, call: ModuleCall) => Promise<Response>;
}

/** One request to the module server: the session whose token it carries, and a signal that aborts when its client goes away. */
export interface ModuleCall {
  readonly sessionId: string;
  readonly signal: AbortSignal;
}

/** The path prefix whose GET requests go to the module server, followed by the module token. */
const modulesPrefix = '/modules/';

/**
 * The largest request body the proxy reads, 32 MiB: the Messages API refuses requests over 32 MB, so nothing larger could succeed upstream, and a real Claude Code request (a long conversation with a few base64 images) stays at a few MiB, far under it.
 */
export const requestBodyLimit = 33_554_432;

/** The most requests one session may have in flight; spend is checked per request, so this bounds the overshoot past a cap. */
export const inFlightLimit = 2;

/** A request that passed every check, ready to forward. */
interface Admitted {
  readonly route: ProxyRoute;
  readonly call: string;
  readonly search: string;
  readonly session: ProxySession;
  readonly model: string;
  readonly body: string;
  readonly headers: Headers;
}

/** The request headers the proxy passes on to every provider, which adds its own; everything else the client sent, its auth included, is dropped. */
const passedHeaders = ['content-type', 'accept', 'user-agent'];

/** The response headers passed back to the client. */
const returnedHeaders = ['content-type', 'request-id', 'x-request-id', 'retry-after'];

/**
 * Copies the named headers that are present.
 * @param source The headers to read.
 * @param names The names to keep.
 * @returns A new set holding only those headers.
 */
function pick(source: Headers, names: readonly string[]): Headers {
  const picked = new Headers();
  for (const name of names) {
    const value = source.get(name);
    if (value !== null) picked.set(name, value);
  }
  return picked;
}

/**
 * Builds a JSON error reply in the shape both vendors' clients read.
 * @param status The HTTP status.
 * @param type The error type.
 * @param message What happened.
 * @returns The reply.
 */
function refusal(status: number, type: string, message: string): Response {
  return Response.json({ type: 'error', error: { type, code: type, message } }, { status });
}

/**
 * Reads the session token from the normal auth header, never from a path or query.
 * @param request The client request.
 * @returns The token, or an empty text.
 */
function tokenOf(request: Request): string {
  const key = request.headers.get('x-api-key');
  if (key !== null) return key;
  const authorization = request.headers.get('authorization') ?? '';
  return authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
}

/**
 * Tells whether a session or its run reached a cap; spend never decreases, so this only grows.
 * @param session The session.
 * @param spend Its committed spend.
 * @returns Whether to stop.
 */
function capped(session: ProxySession, spend: Spend): boolean {
  return (
    (session.sessionCapMicroUsd !== null && spend.session >= session.sessionCapMicroUsd) ||
    (session.runCapMicroUsd !== null && spend.run >= session.runCapMicroUsd)
  );
}

/**
 * Copies the upstream body to the client while metering its usage; the end, a client cancel and an upstream error each finish exactly once.
 * @param body The upstream body.
 * @param meter Meters the usage.
 * @param finish Records the usage; `whole` is false only when the upstream failed: a client that hangs up once it has the final usage event, as Codex does after `response.completed`, leaves the usage it saw whole.
 * @returns The stream the client reads.
 */
function relay(
  body: ReadableStream<Uint8Array>,
  meter: UsageMeter,
  finish: (whole: boolean) => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  const end = (whole: boolean): void => {
    if (!finished) finish(whole);
    finished = true;
  };
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const next = await fromPromise(() => reader.read(), describeThrown);
      if (!next.ok) {
        end(false);
        controller.error(new Error(next.error));
      } else if (next.value.done) {
        end(true);
        controller.close();
      } else {
        meter.push(next.value.value);
        controller.enqueue(next.value.value);
      }
    },
    cancel: async (reason: unknown) => {
      end(true);
      await fromPromise(() => reader.cancel(reason), describeThrown);
    },
  });
}

/**
 * Builds the sender of one admitted request: the passed headers, then what the provider adds and signs with the credential, to the URL and with the body it names.
 * @param options The proxy options.
 * @param admitted The request.
 * @returns The sender the credential store calls with each credential it tries.
 */
function senderOf(options: ProxyOptions, admitted: Admitted): Authorized {
  const { route, call, search, body } = admitted;
  return (value, kind = 'api_key', account) => {
    const sent = route.outgoing(
      { call, search, body, headers: admitted.headers },
      { value, kind, account },
    );
    const headers = pick(admitted.headers, passedHeaders);
    for (const [name, text] of Object.entries(sent.headers)) headers.set(name, text);
    return options.upstream(sent.url, {
      method: 'POST',
      headers,
      body: sent.body,
      redirect: 'manual',
    });
  };
}

/**
 * Reads an error answer whole and tells of it with a short redacted excerpt, since it carries no usage that would say why the call was lost; any other answer passes as it is.
 * @param options The proxy options.
 * @param session The session that made the call.
 * @param response The provider's answer.
 * @returns The answer to relay, with the same status, headers and body; an error body that cannot be read is relayed empty.
 */
async function toldIfRefused(
  options: ProxyOptions,
  session: ProxySession,
  response: Response,
): Promise<Response> {
  if (response.status < 400) return response;
  const read = await fromPromise(() => response.text(), describeThrown);
  const text = read.ok ? read.value : '';
  const status = String(response.status);
  const reason = vendorExcerpt(text) ?? 'no reason given';
  options.refused?.(session, problem(errors, 'error_proxy_upstream_refused', { status, reason }));
  return new Response(text, { status: response.status, headers: response.headers });
}

/**
 * Forwards one admitted request with the real credential of the exact upstream host, refusing redirects, and records its usage however the body ends.
 * @param options The proxy options.
 * @param admitted The request.
 * @param release Frees the session's in-flight slot.
 * @returns The reply to the client.
 */
async function forward(
  options: ProxyOptions,
  admitted: Admitted,
  release: () => void,
): Promise<Response> {
  const { route, call, session, model } = admitted;
  const requestKey = crypto.randomUUID();
  const store = options.credentialsOf?.(session) ?? options.credentials;
  const sent = await store.use(route.host, senderOf(options, admitted), requestKey, model);
  const answer =
    sent.ok && (sent.value.status < 300 || sent.value.status >= 400) ? sent.value : undefined;
  if (answer === undefined) {
    release();
    return sent.ok
      ? refusal(502, 'redirect_refused', 'the upstream answered with a redirect')
      : refusal(502, 'upstream_unreachable', sent.error.message);
  }
  const response = await toldIfRefused(options, session, answer);
  const meter = usageMeter(route.usage, options.bodyLimit);
  const finish = (whole: boolean): void => {
    release();
    if (route.calls.get(call)?.metered !== true) return;
    const usage = meter.usage();
    options
      .record(session, requestKey, { ...usage, model, complete: usage.complete && whole })
      .then(
        () => undefined,
        (thrown: unknown) => options.lost(requestKey, describeThrown(thrown)),
      );
  };
  const body = relay(response.body ?? new Blob([]).stream(), meter, finish);
  return new Response(body, {
    status: response.status,
    headers: pick(response.headers, returnedHeaders),
  });
}

/**
 * Checks one request: an allow-listed POST call, a live session under its caps, a declared size under the limit, a body its call's schema allows, the session's own priced model.
 * @param options The proxy options.
 * @param request The client request.
 * @returns The admitted request, or the refusal to send.
 */
async function screen(options: ProxyOptions, request: Request): Promise<Admitted | Response> {
  const url = new URL(request.url);
  const route = options.routes.find((candidate) => url.pathname.startsWith(`${candidate.prefix}/`));
  const call = route === undefined ? '' : url.pathname.slice(route.prefix.length);
  const schema = route?.calls.get(call)?.body;
  if (route === undefined || request.method !== 'POST' || schema === undefined)
    return refusal(404, 'not_allowed', 'this call is not allow-listed');
  const session = options.sessionOf(tokenOf(request));
  if (session === undefined || session.ended)
    return refusal(401, 'authentication_error', 'unknown or ended session');
  if (capped(session, await options.spendOf(session)))
    return refusal(402, 'budget_stopped', 'the session or run reached its spending cap');
  const bytes = Number(request.headers.get('content-length') ?? '0');
  if (bytes > requestBodyLimit) {
    const limit = String(requestBodyLimit);
    const tooLarge = problem(errors, 'error_proxy_request_too_large', {
      bytes: String(bytes),
      limit,
    });
    options.refused?.(session, tooLarge);
    return refusal(413, tooLarge.code, tooLarge.message);
  }
  const checked = checkBody(schema, await request.text());
  if (!checked.ok) {
    const refused = problem(errors, 'error_proxy_request_refused', { reason: checked.error });
    options.refused?.(session, refused);
    return refusal(400, refused.code, refused.message);
  }
  const { model, body } = checked.value;
  if (model !== session.model || !options.priced(model))
    return refusal(
      400,
      'model_not_allowed',
      'the request must name the session model, which must have a price',
    );
  return { route, call, search: url.search, session, model, body, headers: request.headers };
}

/**
 * Hands a module request to the module server once its path's first part is the module token of a live session; the token goes in the path because go sends no credentials to a loopback URL over plain HTTP, and it is not the model token, since go prints the URL in its errors.
 * @param modules The module server.
 * @param request The client request.
 * @param path The path after `/modules/`.
 * @returns The module server's answer, or 401.
 */
function moduleRequest(modules: ModuleServer, request: Request, path: string): Promise<Response> {
  const slash = path.indexOf('/');
  const session = slash < 0 ? undefined : modules.sessionOf(path.slice(0, slash));
  if (session === undefined || session.ended)
    return Promise.resolve(refusal(401, 'authentication_error', 'unknown or ended session'));
  const call = { sessionId: session.sessionId, signal: request.signal };
  return modules.serve(path.slice(slash + 1), call);
}

/**
 * Builds the model egress proxy: a GET under `/modules/<module token>/` goes to the module server when there is one; otherwise allow-listed calls only, token to session, budget and in-flight checks, credential swap, exact-host forward, usage metering.
 * @param options What the proxy is wired to.
 * @returns The request handler.
 */
export function proxyHandler(options: ProxyOptions): (request: Request) => Promise<Response> {
  const inFlight = new Map<string, number>();
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (
      options.modules !== undefined &&
      request.method === 'GET' &&
      pathname.startsWith(modulesPrefix)
    )
      return moduleRequest(options.modules, request, pathname.slice(modulesPrefix.length));
    const admitted = await screen(options, request);
    if (admitted instanceof Response) return admitted;
    const id = admitted.session.sessionId;
    const running = inFlight.get(id) ?? 0;
    if (running >= inFlightLimit)
      return refusal(
        429,
        'rate_limit_error',
        'this session already has the most requests in flight',
      );
    inFlight.set(id, running + 1);
    const release = (): void => {
      const left = (inFlight.get(id) ?? 1) - 1;
      if (left === 0) inFlight.delete(id);
      else inFlight.set(id, left);
    };
    return forward(options, admitted, release);
  };
}

/**
 * Builds the server settings: loopback only; a body cap the server enforces while reading, so a body with no Content-Length, or a false one, still stops at the limit; and Bun's longest idle time, 255 seconds, since its 10-second default cut model streams that went quiet while the model read a large prompt.
 * @param options What the proxy is wired to.
 * @param port The port, or 0 for any free one.
 * @returns The settings for Bun.serve.
 */
export function serveOptions(options: ProxyOptions, port: number) {
  return {
    hostname: '127.0.0.1',
    port,
    maxRequestBodySize: requestBodyLimit,
    idleTimeout: 255,
    fetch: proxyHandler(options),
  };
}

/**
 * Starts the proxy on loopback.
 * @param options What the proxy is wired to.
 * @param port The port, or 0 for any free one.
 * @returns The server; stop it to close the port.
 */
export function startProxy(options: ProxyOptions, port: number): Bun.Server<undefined> {
  return Bun.serve(serveOptions(options, port));
}
