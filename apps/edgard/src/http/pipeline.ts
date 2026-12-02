import {
  authorize,
  localScope,
  resolveScope,
  type AccessDependencies,
  type Action,
  type Scope,
} from '@edgar/access';
import { routes, type InputOf, type OutputOf, type RouteName } from '@edgar/contracts';
import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  type Authentication,
  type Problem,
  type Result,
} from '@edgar/core';
import type { z } from 'zod';
import type { Logger } from '../process/logger';
import {
  acceptedAnswer,
  internalAnswer,
  problemAnswer,
  refusedAnswer,
  respond,
  signInAnswer,
  type Answer,
} from './answer';
import { matchRoute } from './match';
import type { Limiter } from './rate';

/** The input of a route after its schema parsed it. */
export type ParsedOf<Name extends RouteName> = z.output<(typeof routes)[Name]['input']>;

/** What a handler gets besides its input: who asks, and when the caller gave up. */
export interface HandlerContext {
  readonly scope: Scope;
  readonly signal: AbortSignal;
}

/** Serves one route: parsed input in, the route's output or a problem out. */
export type Handler<Name extends RouteName> = (
  input: ParsedOf<Name>,
  context: HandlerContext,
) => Promise<Result<OutputOf<Name>, Problem>>;

/** The handlers edgard serves, by route; a route without one answers `unavailable`. */
export type Handlers = { readonly [Name in RouteName]?: Handler<Name> };

/** What the pipeline needs. */
export interface PipelineOptions {
  readonly access: AccessDependencies;
  readonly handlers: Handlers;
  readonly limits: { readonly failures: Limiter; readonly member: Limiter };
  readonly log: Logger;
  readonly maxBodyBytes: number;
  /** True on the local socket: every request is the local principal, whom only the service user can reach. */
  readonly local?: boolean;
  /** The one sign-in still tried for an address past its failed sign-ins, so a valid sign-in is never refused for an address it shares with others; `/mcp` sets its cheap token lookup, and no extension sign-in runs for a blocked address. */
  readonly blockedSignIn?: Authentication;
  /** Answers a request no core route matches, such as an extension's route; a 404 without it. */
  readonly fallback?: (request: Request, address: string) => Promise<Response>;
}

const table: {
  readonly [Name in RouteName]: {
    readonly input: z.ZodType<ParsedOf<Name>, InputOf<Name>>;
    readonly output: z.ZodType<OutputOf<Name>, z.input<(typeof routes)[Name]['output']>>;
  };
} = routes;

/**
 * Refuses a body sent from another site, or one not declared as JSON, so a browser cannot be made to post to Edgar with its sign-in cookie.
 * @param request The request.
 * @returns The refusal, or undefined when the request may be read.
 */
export function sameSiteJson(request: Request): Answer | undefined {
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return refusedAnswer('not_permitted', 'A request from another site is refused.');
  }
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return refusedAnswer(
      'invalid_input',
      'Send the body as JSON, with content-type application/json.',
    );
  }
  return undefined;
}

/** Routes that record a human decision; the local principal and a token sign-in are refused them here, whatever their handlers check. */
const decisions: { readonly [Name in RouteName]?: Action } = {
  questionsAnswer: 'question.answer',
  approvalsDecide: 'approval.decide',
};

/**
 * Reads a request body as JSON of any shape.
 * @param request The request.
 * @param maxBodyBytes The largest body accepted.
 * @returns The value (an empty object for an empty body), or the refusal.
 */
export async function jsonOf(
  request: Request,
  maxBodyBytes: number,
): Promise<Result<unknown, Answer>> {
  const refused = sameSiteJson(request);
  if (refused !== undefined) return err(refused);
  const text = await fromPromise(
    () => request.text(),
    () => undefined,
  );
  if (!text.ok) return err(refusedAnswer('invalid_input', 'The request body could not be read.'));
  if (Buffer.byteLength(text.value) > maxBodyBytes) {
    return err(refusedAnswer('invalid_input', `The request body is over ${maxBodyBytes} bytes.`));
  }
  if (text.value === '') return ok({});
  const parsed = fromThrowing(
    (): unknown => JSON.parse(text.value),
    () => undefined,
  );
  return parsed.ok ? parsed : err(refusedAnswer('invalid_input', 'The request body is not JSON.'));
}

/**
 * Reads the JSON object a request body holds.
 * @param request The request.
 * @param maxBodyBytes The largest body accepted.
 * @returns The object, or the refusal.
 */
async function bodyOf(request: Request, maxBodyBytes: number): Promise<Result<object, Answer>> {
  const json = await jsonOf(request, maxBodyBytes);
  if (!json.ok) return json;
  const value = json.value;
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? ok(value)
    : err(refusedAnswer('invalid_input', 'The request body is not a JSON object.'));
}

/**
 * Reads the raw input of a request: the query of a GET or the JSON body of a POST, with the path parameters on top.
 * @param request The request.
 * @param params The decoded path parameters.
 * @param maxBodyBytes The largest body accepted.
 * @returns The raw input, or the refusal.
 */
export async function rawInput(
  request: Request,
  params: Readonly<Record<string, string>>,
  maxBodyBytes: number,
): Promise<Result<Readonly<Record<string, unknown>>, Answer>> {
  if (request.method === 'GET') {
    return ok({ ...Object.fromEntries(new URL(request.url).searchParams), ...params });
  }
  const body = await bodyOf(request, maxBodyBytes);
  return body.ok ? ok({ ...body.value, ...params }) : body;
}

/**
 * Says which field of an input failed and why, in one bounded line.
 * @param issues The schema's issues.
 * @returns The message.
 */
function describe(issues: readonly z.core.$ZodIssue[]): string {
  const first = issues[0];
  if (first === undefined) return 'The input does not match this route.';
  const field = first.path.map(String).join('.') || 'input';
  return `${field}: ${first.message}`.slice(0, 300);
}

/**
 * Runs one route for a signed-in member: the workspace role for admin routes, strict input, the handler, and its output checked against the route.
 * Operator routes touch one run, so their handlers authorize against that run's project.
 * @param name The route.
 * @param raw The raw input.
 * @param context Who asks, and the request's signal.
 * @param options The pipeline's options.
 * @returns The handler's value, its problem, or the pipeline's own refusal, an output outside the contract logged already.
 */
export async function routeResult<Name extends RouteName>(
  name: Name,
  raw: Readonly<Record<string, unknown>>,
  context: HandlerContext,
  options: PipelineOptions,
): Promise<Result<unknown, Problem | Answer>> {
  if (routes[name].role === 'admin') {
    const allowed = authorize(context.scope, 'settings.write', undefined);
    if (!allowed.ok) return allowed;
  }
  const decision = decisions[name];
  if (
    decision !== undefined &&
    (context.scope.principal.kind === 'local' || context.scope.viaToken)
  ) {
    const refused = authorize(context.scope, decision, undefined);
    if (!refused.ok) return refused;
  }
  const handler: Handler<Name> | undefined = options.handlers[name];
  if (handler === undefined) {
    return err(refusedAnswer('unavailable', 'This build of Edgar does not serve this route.'));
  }
  const input = table[name].input.safeParse(raw);
  if (!input.success) return err(refusedAnswer('invalid_input', describe(input.error.issues)));
  const result = await handler(input.data, context);
  if (!result.ok) return result;
  const output = table[name].output.safeParse(result.value);
  if (output.success) return ok(result.value);
  const errorId = crypto.randomUUID();
  const paths = output.error.issues.map((issue) => issue.path.map(String).join('.'));
  options.log.log('error', 'error_output_contract', { route: name, errorId, paths });
  return err(internalAnswer(errorId));
}

/**
 * Turns what a route gave into its answer: a problem is logged and answered with its kind, an internal one or a database one only by an error id.
 * @param result The value, the problem, or the refusal already made.
 * @param route The route, for the log.
 * @param log Where refusals and internal errors go.
 * @returns The answer.
 */
export function answerOf(
  result: Result<unknown, Problem | Answer>,
  route: string,
  log: Logger,
): Answer {
  if (result.ok) return acceptedAnswer(result.value);
  const failure = result.error;
  if ('status' in failure) return failure;
  const errorId = crypto.randomUUID();
  const internal = failure.kind === 'internal' || failure.code.startsWith('error_database_');
  if (!internal) {
    log.log('info', 'refused', { route, code: failure.code });
    return problemAnswer(failure, errorId);
  }
  log.log('error', failure.code, { route, errorId, kind: failure.kind });
  return internalAnswer(errorId);
}

/**
 * Answers one route for a signed-in member, as `routeResult` runs it.
 * @param name The route.
 * @param raw The raw input.
 * @param context Who asks, and the request's signal.
 * @param options The pipeline's options.
 * @returns The answer.
 */
export async function answerRoute<Name extends RouteName>(
  name: Name,
  raw: Readonly<Record<string, unknown>>,
  context: HandlerContext,
  options: PipelineOptions,
): Promise<Answer> {
  return answerOf(await routeResult(name, raw, context, options), name, options.log);
}

/**
 * Refuses a request no route answers.
 * @returns The refusal.
 */
export function notFound(): Answer {
  return refusedAnswer('not_found', 'No route answers this method and path.');
}

/**
 * Refuses a request over a rate limit.
 * @param seconds When to try again.
 * @returns The refusal.
 */
function tooMany(seconds: number): Answer {
  return refusedAnswer('rate_limited', `Too many requests; try again in ${seconds} s.`);
}

/**
 * Admits one request: an address past its failed sign-ins is refused before signing in again, or, when `blockedSignIn` is set, tried with that sign-in alone and refused only once it fails, a failed sign-in counts against its address, and every signed-in request counts against its member alone, so members behind one shared proxy never share a limit.
 * @param request The request.
 * @param address The client address.
 * @param options The pipeline's options.
 * @returns The member's scope, or the refusal.
 */
export async function admit(
  request: Request,
  address: string,
  options: PipelineOptions,
): Promise<Result<Scope, Answer>> {
  if (options.local === true) {
    const own = options.limits.member.take('local');
    return own.ok ? ok(localScope()) : err(tooMany(own.retryAfterSeconds));
  }
  const blocked = options.limits.failures.check(address);
  const only = blocked.ok ? undefined : options.blockedSignIn;
  if (!blocked.ok && only === undefined) return err(tooMany(blocked.retryAfterSeconds));
  const access =
    only === undefined ? options.access : { ...options.access, authentications: [only] };
  const scope = await resolveScope(access, request);
  if (!scope.ok) {
    if (!blocked.ok) return err(tooMany(blocked.retryAfterSeconds));
    options.limits.failures.take(address);
    options.access.refused(scope.error);
    return err(signInAnswer(scope.error));
  }
  const own = options.limits.member.take(scope.value.key);
  return own.ok ? scope : err(tooMany(own.retryAfterSeconds));
}

/**
 * Builds the HTTP API in the design's order: route, rate limit, sign-in, then `answerRoute`.
 * @param options What the pipeline needs.
 * @returns A function answering one request from one client address.
 */
export function createPipeline(
  options: PipelineOptions,
): (request: Request, address: string) => Promise<Response> {
  return async (request, address) => {
    const match = matchRoute(request.method, new URL(request.url).pathname);
    if (match === undefined) {
      return options.fallback === undefined
        ? respond(notFound())
        : options.fallback(request, address);
    }
    const scope = await admit(request, address, options);
    if (!scope.ok) return respond(scope.error);
    const raw = await rawInput(request, match.params, options.maxBodyBytes);
    if (!raw.ok) return respond(raw.error);
    const context = { scope: scope.value, signal: request.signal };
    return respond(await answerRoute(match.name, raw.value, context, options));
  };
}
