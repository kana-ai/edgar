import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  readBounded,
  type Fetcher,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { z } from 'zod';
import { uptimeFailure, badAnswer, held, resetOf, unanswered, type Call } from './mapping';

/** How long one call may take before it is abandoned. */
const timeoutMilliseconds = 15_000;

/** The largest answer body read; a bigger one is a bad answer. */
export const maximumBytes = 8_388_608;

/** One GET: its facts, the URL, the headers and an optional byte budget below the cap. */
export interface Request extends Call {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly budget?: number;
}

/** A successful answer: its JSON, its headers and the bytes it took. */
export interface Answer {
  readonly json: unknown;
  readonly headers: Headers;
  readonly bytes: number;
}

/** Sends calls to UptimeRobot, once each, and holds every call while the last Retry-After lasts. */
export interface Transport {
  readonly send: (request: Request, signal: AbortSignal) => Promise<Result<Answer, ProviderError>>;
}

/** A refused call: its provider error, and when calls may be sent again if UptimeRobot said. */
interface Refusal {
  readonly error: ProviderError;
  readonly reset: number | undefined;
}

const Failure = z.object({
  code: z.string().max(100),
  message: z.union([z.string().max(4000), z.array(z.string().max(4000)).max(20)]).optional(),
});

const vendorShape = /^[0-9]{3}-[0-9]{3}$/;

/** UptimeRobot's API, version 3; every call goes here and nowhere else. */
const apiBase = 'https://api.uptimerobot.com/v3';

/**
 * Reads the stable error code of a failed answer; a plain text body, as a 429 may send, has none.
 * @param json The failed answer's body.
 * @returns The vendor code, if any, and the error as a cause.
 */
function vendorOf(json: unknown): {
  readonly vendorCode: string | undefined;
  readonly error: unknown;
} {
  const parsed = Failure.safeParse(json);
  if (!parsed.success) return { vendorCode: undefined, error: undefined };
  const { code } = parsed.data;
  return { vendorCode: vendorShape.test(code) ? code : undefined, error: parsed.data };
}

/**
 * Sends one call, once, with a timeout, and reads its answer within the byte cap; a redirect is a failure, never followed.
 * @param fetch The guarded fetcher.
 * @param request The call.
 * @param signal Cancels the call.
 * @param now The clock, in milliseconds.
 * @returns The answer of a 2xx, or the refusal with its reset.
 */
async function exchange(
  fetch: Fetcher,
  request: Request,
  signal: AbortSignal,
  now: () => number,
): Promise<Result<Answer, Refusal>> {
  const init: RequestInit = {
    method: 'GET',
    redirect: 'manual',
    headers: request.headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
  };
  const budget = Math.min(request.budget ?? maximumBytes, maximumBytes);
  const sent = await fromPromise(
    () => fetch(request.url, init),
    (thrown) => thrown,
  );
  if (!sent.ok) return err({ error: unanswered(request, sent.error), reset: undefined });
  const { status, headers } = sent.value;
  const read = await readBounded(sent.value.body, budget);
  if (!read.ok) return err({ error: unanswered(request, read.error), reset: undefined });
  const reason = `the body is over ${budget} bytes`;
  if (read.value.cut)
    return err({ error: badAnswer(request, { status, reason }), reset: undefined });
  const json = fromThrowing(
    (): unknown => JSON.parse(new TextDecoder().decode(read.value.bytes)),
    () => undefined,
  );
  if (status >= 200 && status < 300 && json.ok)
    return ok({ json: json.value, headers, bytes: read.value.bytes.length });
  if (status >= 200 && status < 300)
    return err({ error: badAnswer(request, { status }), reset: undefined });
  const reset = resetOf(headers, now());
  const { vendorCode, error } = vendorOf(json.ok ? json.value : undefined);
  const failed = { status, vendorCode, reset, cause: { status, error } };
  return err({ error: uptimeFailure(request, failed), reset });
}

/**
 * Builds the transport of one mount: it sends each call once, and while a Retry-After UptimeRobot gave has not passed, it refuses calls without sending them.
 * @param fetch The guarded fetcher.
 * @param now The clock, in milliseconds.
 * @returns The transport.
 */
export function transport(fetch: Fetcher, now: () => number): Transport {
  let until = 0;
  return {
    send: async (request, signal) => {
      if (now() < until) return err(held(request, until));
      const answer = await exchange(fetch, request, signal, now);
      if (answer.ok) return answer;
      if (answer.error.reset !== undefined) until = answer.error.reset;
      return err(answer.error.error);
    },
  };
}

/** Reads UptimeRobot's API with the account's read-only key. */
export interface Session {
  readonly get: (
    call: Call,
    path: string,
    query: URLSearchParams,
    signal: AbortSignal,
    budget?: number,
  ) => Promise<Result<Answer, ProviderError>>;
}

/**
 * Builds the session of one mount: one transport, the key sent as a bearer token on every call.
 * @param context The guarded fetcher, the API key and the clock.
 * @returns The session.
 */
export function session(context: {
  readonly fetch: Fetcher;
  readonly key: Secret;
  readonly now: () => number;
}): Session {
  const http = transport(context.fetch, context.now);
  return {
    get: async (call, path, query, signal, budget) => {
      const headers = {
        accept: 'application/json',
        authorization: `Bearer ${context.key.reveal()}`,
      };
      const url = `${apiBase}${path}?${query.toString()}`;
      return http.send(
        { ...call, url, headers, ...(budget === undefined ? {} : { budget }) },
        signal,
      );
    },
  };
}
