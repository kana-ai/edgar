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

/** One POST to a Google endpoint: the call's facts, the fetcher, the URL, the headers, the body and the byte budget of the answer. */
export interface PostRequest extends Call {
  readonly fetch: Fetcher;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly budget: number;
}

/** A successful answer: its JSON, the bytes it took, and whether the budget cut it, in which case there is no JSON. */
export interface Posted {
  readonly json: unknown;
  readonly bytes: number;
  readonly cut: boolean;
}

const timeoutMilliseconds = 30_000;

const Failure = z.object({
  error: z.union([
    z.object({
      code: z.number().optional(),
      status: z.string().max(100).optional(),
      message: z.string().max(4000).optional(),
    }),
    z.string().max(100),
  ]),
  error_description: z.string().max(4000).optional(),
});

/**
 * Reads the vendor code of a failed answer: the google.rpc status of an API error, or the OAuth error of a token error.
 * @param json The failed answer's body.
 * @returns The vendor code and the error as a cause, never with a token in it.
 */
function vendorOf(json: unknown): {
  readonly vendorCode: string | undefined;
  readonly error: unknown;
} {
  const parsed = Failure.safeParse(json);
  if (!parsed.success) return { vendorCode: undefined, error: undefined };
  const { error } = parsed.data;
  return { vendorCode: typeof error === 'string' ? error : error.status, error: parsed.data };
}

/**
 * Sends one POST to Google, once, with a timeout, and reads the answer within its budget; a redirect is a failure, never followed.
 * @param request The call, the URL, the headers, the body and the budget.
 * @param signal Cancels the call.
 * @returns The JSON of a 200 answer, a 200 answer the budget cut, or the classified failure.
 */
export async function post(
  request: PostRequest,
  signal: AbortSignal,
): Promise<Result<Posted, ProviderError>> {
  const init: RequestInit = {
    method: 'POST',
    redirect: 'manual',
    headers: request.headers,
    body: request.body,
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
  const bytes = read.value.bytes.length;
  if (read.value.cut && status === 200) return ok({ json: undefined, bytes, cut: true });
  const json = fromThrowing(
    (): unknown => JSON.parse(new TextDecoder().decode(read.value.bytes)),
    () => undefined,
  );
  if (status === 200 && json.ok) return ok({ json: json.value, bytes, cut: false });
  if (status === 200) return err(badAnswer(request, { status }));
  const { vendorCode, error } = vendorOf(json.ok ? json.value : undefined);
  return err(googleFailure(request, status, vendorCode, { status, error }));
}
