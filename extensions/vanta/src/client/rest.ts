import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  readBounded,
  type Fetcher,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { resetOf, vantaVendor, type Call, type Vendor } from './mapping';

/** How long one call may take before it is abandoned. */
const timeoutMilliseconds = 15_000;

/** The largest answer body read; a bigger one is a bad answer. */
export const maximumBytes = 8_388_608;

/** One call: its facts, the URL, the method, the headers and an optional body. */
export interface Request extends Call {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** A successful answer: its JSON, its headers and the bytes it took. */
export interface Answer {
  readonly json: unknown;
  readonly headers: Headers;
  readonly bytes: number;
}

/** Sends calls, once each, and holds every call while the last Retry-After lasts. */
export interface Transport {
  readonly send: (request: Request, signal: AbortSignal) => Promise<Result<Answer, ProviderError>>;
}

/** A refused call: its provider error, and when calls may be sent again if Vanta said. */
interface Refusal {
  readonly error: ProviderError;
  readonly reset: number | undefined;
}

const Failure = z.object({
  error: z.string().max(4000),
  error_description: z.string().max(4000).optional(),
});

/** GitHub's refusal body, which carries words and no code. */
const Said = z.object({ message: z.string().max(4000) });

const vendorShape = /^[a-z_]{1,64}$/;

/**
 * Reads the OAuth error code of a failed answer; a sentence in its place is never taken as a code, and GitHub's message, which has no code, is kept as the error.
 * @param json The failed answer's body.
 * @returns The vendor code, if any, and the error as a cause.
 */
function vendorOf(json: unknown): {
  readonly vendorCode: string | undefined;
  readonly error: unknown;
} {
  const parsed = Failure.safeParse(json);
  if (!parsed.success) {
    const said = Said.safeParse(json);
    return { vendorCode: undefined, error: said.success ? said.data : undefined };
  }
  const code = parsed.data.error;
  return { vendorCode: vendorShape.test(code) ? code : undefined, error: parsed.data };
}

/**
 * Sends one call, once, with a timeout, and reads its answer within the byte cap; a redirect is a failure, never followed.
 * @param fetch The guarded fetcher.
 * @param request The call.
 * @param signal Cancels the call.
 * @param clock The clock, in milliseconds, and how the vendor's failures are built.
 * @returns The answer of a 2xx, with no JSON when its body is empty, or the refusal with its reset.
 */
async function exchange(
  fetch: Fetcher,
  request: Request,
  signal: AbortSignal,
  clock: { readonly now: () => number; readonly vendor: Vendor },
): Promise<Result<Answer, Refusal>> {
  const { now, vendor } = clock;
  const init: RequestInit = {
    method: request.method,
    redirect: 'manual',
    headers: request.headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
    ...(request.body === undefined ? {} : { body: request.body }),
  };
  const sent = await fromPromise(
    () => fetch(request.url, init),
    (thrown) => thrown,
  );
  if (!sent.ok) return err({ error: vendor.unanswered(request, sent.error), reset: undefined });
  const { status, headers } = sent.value;
  const read = await readBounded(sent.value.body, maximumBytes);
  if (!read.ok) return err({ error: vendor.unanswered(request, read.error), reset: undefined });
  const reason = `the body is over ${maximumBytes} bytes`;
  if (read.value.cut)
    return err({ error: vendor.badAnswer(request, { status, reason }), reset: undefined });
  const json = fromThrowing(
    (): unknown => JSON.parse(new TextDecoder().decode(read.value.bytes)),
    () => undefined,
  );
  if (status >= 200 && status < 300 && read.value.bytes.length === 0)
    return ok({ json: undefined, headers, bytes: 0 });
  if (status >= 200 && status < 300 && json.ok)
    return ok({ json: json.value, headers, bytes: read.value.bytes.length });
  if (status >= 200 && status < 300)
    return err({ error: vendor.badAnswer(request, { status }), reset: undefined });
  const reset = resetOf(headers, now());
  const { vendorCode, error } = vendorOf(json.ok ? json.value : undefined);
  const failed = { status, vendorCode, reset, cause: { status, error } };
  return err({ error: vendor.failure(request, failed), reset });
}

/**
 * Builds the transport of one mount and vendor: it sends each call once, and while a Retry-After the vendor gave has not passed, it refuses calls without sending them.
 * @param fetch The guarded fetcher.
 * @param now The clock, in milliseconds.
 * @param vendor How the vendor's failures are built; Vanta's unless given.
 * @returns The transport.
 */
export function transport(
  fetch: Fetcher,
  now: () => number,
  vendor: Vendor = vantaVendor,
): Transport {
  let until = 0;
  return {
    send: async (request, signal) => {
      if (now() < until) return err(vendor.held(request, until));
      const answer = await exchange(fetch, request, signal, { now, vendor });
      if (answer.ok) return answer;
      if (answer.error.reset !== undefined) until = answer.error.reset;
      return err(answer.error.error);
    },
  };
}
