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
import { badAnswer, googleFailure, unanswered, type Call } from './mapping';

/** One GET to Secret Manager: the call's facts, the fetcher, the URL, the headers and the byte budget of the answer. */
export interface GetRequest extends Call {
  readonly fetch: Fetcher;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly budget: number;
}

/** A successful answer: its JSON, or no JSON when the budget cut it. */
export interface Answer {
  readonly json: unknown;
  readonly cut: boolean;
}

const timeoutMilliseconds = 15_000;

const Failure = z.object({
  error: z.object({
    code: z.number().optional(),
    status: z.string().max(100).optional(),
    message: z.string().max(4000).optional(),
  }),
});

/**
 * Reads the google.rpc status of a failed answer.
 * @param json The failed answer's body, or undefined when it is not JSON.
 * @returns The vendor code and the vendor's error as a cause.
 */
function vendorOf(json: unknown): {
  readonly vendorCode: string | undefined;
  readonly error: unknown;
} {
  const parsed = Failure.safeParse(json);
  if (!parsed.success) return { vendorCode: undefined, error: undefined };
  return { vendorCode: parsed.data.error.status, error: parsed.data };
}

/**
 * Sends one GET to Secret Manager, once, with a timeout, and reads the answer within its budget; a redirect is a failure, never followed.
 * @param request The call, the URL, the headers and the budget.
 * @param signal Cancels the call.
 * @returns The JSON of a 200 answer, a 200 answer the budget cut, or the classified failure.
 */
export async function get(
  request: GetRequest,
  signal: AbortSignal,
): Promise<Result<Answer, ProviderError>> {
  const init: RequestInit = {
    method: 'GET',
    redirect: 'manual',
    headers: request.headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
  };
  const sent = await fromPromise(
    () => request.fetch(request.url, init),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(unanswered(request, sent.error));
  const { status } = sent.value;
  const read = await readBounded(sent.value.body, request.budget);
  if (!read.ok) return err(unanswered(request, read.error));
  if (read.value.cut && status === 200) return ok({ json: undefined, cut: true });
  const json = fromThrowing(
    (): unknown => JSON.parse(new TextDecoder().decode(read.value.bytes)),
    () => undefined,
  );
  if (status === 200 && json.ok) return ok({ json: json.value, cut: false });
  if (status === 200) return err(badAnswer(request, { status }));
  const { vendorCode, error } = vendorOf(json.ok ? json.value : undefined);
  return err(googleFailure(request, status, vendorCode, { status, error }));
}
