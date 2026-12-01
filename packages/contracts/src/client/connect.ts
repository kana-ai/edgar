import { fromPromise } from '@edgar/core';
import { z } from 'zod';
import { refused, type Outcome } from '../outcome/envelope';
import { Refusal, refusalStatus } from '../outcome/refusal';
import { routes, type InputOf, type OutputOf, type RouteName } from '../routes/table';
import { extensionRequestOf, insideMount, requestOf, type PreparedRequest } from './request';

/** Where edgard answers: an origin, with a bearer token through a proxy, or a unix socket on the same machine. */
export interface ClientOptions {
  readonly origin: string;
  readonly token?: string;
  readonly socket?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** Calls the API by route name; every expected failure is an `Outcome` refusal, and a contract break throws `ContractBreak`. */
export interface Client {
  readonly call: <Name extends RouteName>(
    name: Name,
    input: InputOf<Name>,
    signal?: AbortSignal,
  ) => Promise<Outcome<OutputOf<Name>>>;
  readonly invoke: (
    name: RouteName,
    input: unknown,
    signal?: AbortSignal,
  ) => Promise<Outcome<unknown>>;
  /** Calls a route an extension mounts under `/v1/x/<mountId>`; its value is unknown here, for the caller to parse. */
  readonly extension: (
    method: 'GET' | 'POST',
    mountId: string,
    path: string,
    input: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ) => Promise<Outcome<unknown>>;
}

/** edgard answered outside its contract: a bug in edgard or a proxy in the way, never an expected failure. */
export class ContractBreak extends Error {
  readonly _tag = 'contract_break';
}

const envelope = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ ok: z.literal(false), error: Refusal }),
]);

const outputs: {
  readonly [Name in RouteName]: {
    readonly output: z.ZodType<OutputOf<Name>, z.input<(typeof routes)[Name]['output']>>;
  };
} = routes;

const unreachable = refused(
  'unavailable',
  'Edgar could not be reached in time.',
  'Check that edgard is running and that this address is right.',
);

const foreign = refused(
  'unavailable',
  'Something other than Edgar answered.',
  'Check the proxy or load balancer in front of edgard.',
);

/** What came back over the wire: nothing in time, a body that is not JSON, or a JSON body with its status. */
type Answer =
  | { readonly kind: 'unreachable' }
  | { readonly kind: 'foreign' }
  | { readonly kind: 'json'; readonly status: number; readonly body: unknown };

/**
 * Sends one prepared request and reads its JSON body.
 * @param options Where edgard answers.
 * @param request The request.
 * @param signal Cancels the request; a timeout is always added.
 * @returns What came back.
 */
async function send(
  options: ClientOptions,
  request: PreparedRequest,
  signal: AbortSignal | undefined,
): Promise<Answer> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (request.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
  const init = {
    method: request.method,
    headers,
    body: request.body ?? null,
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  };
  const run = options.fetch ?? fetch;
  const response = await fromPromise(
    () => run(request.url, options.socket === undefined ? init : { ...init, unix: options.socket }),
    () => undefined,
  );
  if (!response.ok || response.value === undefined) return { kind: 'unreachable' };
  const body = await fromPromise(
    () => response.value.json(),
    () => undefined,
  );
  if (!body.ok || body.value === undefined) return { kind: 'foreign' };
  return { kind: 'json', status: response.value.status, body: body.value };
}

/**
 * Parses a JSON answer against one route's output schema and checks its status.
 * @param schema The route's output schema.
 * @param status The HTTP status.
 * @param body The JSON body.
 * @returns The outcome; a body or status outside the contract throws `ContractBreak`.
 */
function parseOutcome<Schema extends z.ZodType>(
  schema: Schema,
  status: number,
  body: unknown,
): Outcome<z.output<Schema>> {
  const answer = envelope.safeParse(body);
  if (!answer.success) throw new ContractBreak('edgard answered outside its contract');
  if (!answer.data.ok) {
    const { code, errorId } = answer.data.error;
    const internal = code === 'unavailable' && errorId !== undefined && status === 500;
    if (status !== refusalStatus[code] && !internal) {
      throw new ContractBreak(`edgard refused with ${code} under status ${status}`);
    }
    return { ok: false, error: answer.data.error };
  }
  if (status < 200 || status > 299)
    throw new ContractBreak(`edgard accepted under status ${status}`);
  const value = schema.safeParse(answer.data.value);
  if (!value.success) throw new ContractBreak('edgard answered a value outside its contract');
  return { ok: true, value: value.data };
}

/**
 * Calls one route: parses the input first, so invalid input sends nothing.
 * @param options Where edgard answers.
 * @param name The route.
 * @param input The input, checked against the route's schema.
 * @param signal Cancels the request.
 * @returns The outcome.
 */
async function callRoute<Name extends RouteName>(
  options: ClientOptions,
  name: Name,
  input: unknown,
  signal: AbortSignal | undefined,
): Promise<Outcome<OutputOf<Name>>> {
  const parsed = routes[name].input.safeParse(input);
  if (!parsed.success) {
    return refused('invalid_input', `The input for ${name} is not valid.`, 'Check each value.');
  }
  const answer = await send(options, requestOf(options.origin, name, parsed.data), signal);
  if (answer.kind === 'unreachable') return unreachable;
  if (answer.kind === 'foreign') return foreign;
  return parseOutcome(outputs[name].output, answer.status, answer.body);
}

/**
 * Calls a route an extension mounts; its value is unknown, so only the envelope and status are checked here.
 * @param options Where edgard answers.
 * @param request The request.
 * @param signal Cancels the request.
 * @returns The outcome.
 */
async function callExtension(
  options: ClientOptions,
  request: PreparedRequest,
  signal: AbortSignal | undefined,
): Promise<Outcome<unknown>> {
  const answer = await send(options, request, signal);
  if (answer.kind === 'unreachable') return unreachable;
  if (answer.kind === 'foreign') return foreign;
  return parseOutcome(z.unknown(), answer.status, answer.body);
}

/**
 * Opens a client on one edgard.
 * @param options Where edgard answers.
 * @returns The client: `call` for typed callers, `invoke` for callers that build input at run time, such as the command line.
 */
export function createClient(options: ClientOptions): Client {
  return {
    call: (name, input, signal) => callRoute(options, name, input, signal),
    invoke: (name, input, signal) => callRoute(options, name, input, signal),
    extension: (method, mountId, path, input, signal) =>
      insideMount(mountId, path)
        ? callExtension(
            options,
            extensionRequestOf(options.origin, method, mountId, path, input),
            signal,
          )
        : Promise.resolve(
            refused(
              'invalid_input',
              'This address leaves the extension it names.',
              'Use the mount id and a path of its own routes.',
            ),
          ),
  };
}
