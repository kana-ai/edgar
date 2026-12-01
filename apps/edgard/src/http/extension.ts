import { authorize, type Scope } from '@edgar/access';
import {
  err,
  ok,
  problem,
  type ExtensionMount,
  type MountContext,
  type MountedRoute,
  type Problem,
  type Result,
  type Role,
  type RouteCaller,
  type RouteRequest,
} from '@edgar/core';
import { errors } from '../error';
import type { FindName } from '../handlers/access';
import type { Share, Unshare } from '../handlers/shares';
import type { ReadWriting, Write } from '../handlers/writings';
import type { Logger } from '../process/logger';
import { respond, type Answer } from './answer';
import { isRouteName, matchParts } from './match';
import {
  admit,
  answerOf,
  notFound,
  rawInput,
  routeResult,
  type HandlerContext,
  type PipelineOptions,
} from './pipeline';

/** One route of a mount, with its path split for matching. */
export interface ExtensionEntry {
  readonly mountId: string;
  readonly route: MountedRoute;
  readonly parts: readonly string[];
}

/** What serving extension routes needs: the mounted routes, the caller's name, and the ports a route's request reaches. */
export interface ExtensionServing {
  readonly entries: readonly ExtensionEntry[];
  readonly name: FindName;
  readonly write: Write;
  readonly writing: ReadWriting;
  readonly share: Share;
  readonly unshare: Unshare;
}

/**
 * Builds the routes of every mount that has some, once; a mount whose routes fail to build is logged and left out.
 * @param mounts The mounted extensions.
 * @param context The API's host context.
 * @param log Where a failed build is logged.
 * @returns The routes in mount order.
 */
export function extensionEntries(
  mounts: readonly ExtensionMount[],
  context: MountContext,
  log: Logger,
): readonly ExtensionEntry[] {
  return mounts.flatMap((mount) => {
    const built = mount.routes?.(context);
    if (built === undefined) return [];
    if (!built.ok) {
      log.log('error', 'extension_routes_failed', { mount: mount.mountId, code: built.error.code });
      return [];
    }
    return built.value.map((route) => ({
      mountId: mount.mountId,
      route,
      parts: route.path.split('/').slice(1),
    }));
  });
}

/**
 * Matches a method and path to a mounted route at `/v1/x/<mountId><route path>`.
 * @param entries The mounted routes.
 * @param method The HTTP method.
 * @param path The URL path, still encoded.
 * @returns The route and its parameters, or undefined.
 */
export function matchExtension(
  entries: readonly ExtensionEntry[],
  method: string,
  path: string,
):
  | { readonly entry: ExtensionEntry; readonly params: Readonly<Record<string, string>> }
  | undefined {
  const [, version, x, mountId, ...rest] = path.split('/');
  if (version !== 'v1' || x !== 'x') return undefined;
  for (const entry of entries) {
    if (entry.mountId !== mountId || entry.route.method !== method) continue;
    const params = matchParts(entry.parts, rest);
    if (params !== undefined) return { entry, params };
  }
  return undefined;
}

/**
 * Checks the caller against a route's least role: any member for viewer, the workspace's Operator for operator, settings.write for admin.
 * @param scope Who asks.
 * @param role The route's least role.
 * @returns The scope, or error_access_denied.
 */
function allowedFor(scope: Scope, role: Role): Result<Scope, Problem> {
  switch (role) {
    case 'viewer':
      return ok(scope);
    case 'operator':
      return authorize(scope, 'run.retry', undefined);
    case 'admin':
      return authorize(scope, 'settings.write', undefined);
    default:
      role satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Calls a core route by name as the caller, turning the pipeline's own refusals into problems.
 * @param name The route's name.
 * @param input The raw input.
 * @param context Who asks, and the request's signal.
 * @param options The pipeline's options.
 * @returns The route's value, or its problem.
 */
async function callRoute(
  name: string,
  input: Readonly<Record<string, unknown>>,
  context: HandlerContext,
  options: PipelineOptions,
): Promise<Result<unknown, Problem>> {
  if (!isRouteName(name))
    return err(problem(errors, 'error_extension_call_unknown', { route: name }));
  const result = await routeResult(name, input, context, options);
  if (result.ok) return result;
  const failure = result.error;
  if (!('status' in failure)) return err(failure);
  const reason = failure.body.ok ? 'no reason' : failure.body.error.message;
  return failure.status === 500
    ? err(problem(errors, 'error_extension_call_failed', { route: name }))
    : err(problem(errors, 'error_extension_call_refused', { route: name, reason }));
}

/**
 * Builds the request a route gets: who calls, and each port with the caller's own rights, for this mount only.
 * @param serving The ports.
 * @param mountId The mount whose route answers.
 * @param context Who asks, and the request's signal.
 * @param options The pipeline's options, which a call to a core route goes through.
 * @returns The request, or the database failure reading the caller's name.
 */
async function requestOf(
  serving: ExtensionServing,
  mountId: string,
  context: HandlerContext,
  options: PipelineOptions,
): Promise<Result<RouteRequest, Problem>> {
  const { scope } = context;
  const name = await serving.name(scope);
  if (!name.ok) return name;
  const standing = scope.roleIn(undefined);
  const caller: RouteCaller = {
    memberId: scope.principal.kind === 'member' ? scope.principal.member : undefined,
    name: name.value,
    role: standing === 'none' ? 'viewer' : standing,
  };
  return ok({
    caller,
    call: (route, input) => callRoute(route, input, context, options),
    write: (order) => serving.write(mountId, scope, order),
    writing: (runId) => serving.writing(mountId, scope, runId),
    share: (text) => serving.share(mountId, scope, text),
    unshare: (token) => serving.unshare(mountId, scope, token),
  });
}

/**
 * Answers one mounted route for a caller: its least role, its request, then the route, which parses its input and output.
 * @param entry The route.
 * @param raw The raw input.
 * @param context Who asks, and the request's signal.
 * @param serving The ports.
 * @param options The pipeline's options.
 * @returns The answer.
 */
async function answerExtension(
  entry: ExtensionEntry,
  raw: Readonly<Record<string, unknown>>,
  context: HandlerContext,
  serving: ExtensionServing,
  options: PipelineOptions,
): Promise<Answer> {
  const where = `${entry.route.method} /v1/x/${entry.mountId}${entry.route.path}`;
  const allowed = allowedFor(context.scope, entry.route.role);
  if (!allowed.ok) return answerOf(allowed, where, options.log);
  const request = await requestOf(serving, entry.mountId, context, options);
  if (!request.ok) return answerOf(request, where, options.log);
  return answerOf(await entry.route.handle(raw, request.value), where, options.log);
}

/**
 * Builds the endpoint of the mounted routes, for a request no core route matches: the same sign-in, limits and body rules as the core routes.
 * @param serving The mounted routes and their ports.
 * @param options The pipeline's options.
 * @returns The endpoint.
 */
export function serveExtensions(
  serving: ExtensionServing,
  options: PipelineOptions,
): (request: Request, address: string) => Promise<Response> {
  return async (request, address) => {
    const path = new URL(request.url).pathname;
    const found = matchExtension(serving.entries, request.method, path);
    if (found === undefined) return respond(notFound());
    const scope = await admit(request, address, options);
    if (!scope.ok) return respond(scope.error);
    const raw = await rawInput(request, found.params, options.maxBodyBytes);
    if (!raw.ok) return respond(raw.error);
    const context = { scope: scope.value, signal: request.signal };
    return respond(await answerExtension(found.entry, raw.value, context, serving, options));
  };
}
