import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  type Fetcher,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { z } from 'zod';
import { badAnswer, linearFailure, unanswered, type Call } from './mapping';

/** Linear's one GraphQL endpoint; every call goes here and nowhere else. */
export const linearEndpoint = 'https://api.linear.app/graphql';

/** How long one call may take before it is abandoned. */
const timeoutMilliseconds = 15_000;

/** The largest answer body read; a bigger one is a bad answer. */
export const maximumBytes = 4_194_304;

/** One GraphQL call: the call's facts, the fetcher, the API key, the document and its variables. */
export interface GraphqlRequest extends Call {
  readonly fetch: Fetcher;
  readonly token: Secret;
  readonly query: string;
  readonly variables: Readonly<Record<string, unknown>>;
}

const Envelope = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        message: z.string().max(4000).optional(),
        extensions: z.object({ code: z.string().max(200).optional() }).optional(),
      }),
    )
    .max(100)
    .optional(),
});

/**
 * Reads a response body as text, stopping once it passes the size cap.
 * @param response The response.
 * @returns The text, or why it could not be read: lost when the read itself broke off, as on a timeout.
 */
async function boundedText(
  response: Response,
): Promise<Result<string, { readonly lost: boolean; readonly cause: unknown }>> {
  const body = response.body;
  if (body === null) return ok('');
  const chunks: Uint8Array[] = [];
  const read = await fromPromise(
    async () => {
      const reader = body.getReader();
      let size = 0;
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        const chunk: unknown = next.value;
        size += chunk instanceof Uint8Array ? chunk.byteLength : Infinity;
        if (!(chunk instanceof Uint8Array) || size > maximumBytes) {
          await reader.cancel();
          return false;
        }
        chunks.push(chunk);
      }
      return true;
    },
    (thrown) => ({ lost: true, cause: thrown }),
  );
  if (!read.ok) return read;
  if (!read.value) return err({ lost: false, cause: `the body is over ${maximumBytes} bytes` });
  return ok(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Sends one GraphQL document to Linear, once, with a timeout; a redirect comes back as a failure, never followed.
 * @param request The call, the key and the document.
 * @param signal Cancels the call.
 * @returns The answer's `data`, or the classified failure; a 200 with an `errors` array is a failure.
 */
export async function graphql(
  request: GraphqlRequest,
  signal: AbortSignal,
): Promise<Result<unknown, ProviderError>> {
  const init: RequestInit = {
    method: 'POST',
    redirect: 'manual',
    headers: { authorization: request.token.reveal(), 'content-type': 'application/json' },
    body: JSON.stringify({ query: request.query, variables: request.variables }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
  };
  const sent = await fromPromise(
    () => request.fetch(linearEndpoint, init),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(unanswered(request, sent.error));
  const { status, headers } = sent.value;
  const text = await boundedText(sent.value);
  if (!text.ok) {
    const { lost, cause } = text.error;
    return err(lost ? unanswered(request, cause) : badAnswer(request, { status, reason: cause }));
  }
  const json = fromThrowing(
    (): unknown => JSON.parse(text.value),
    () => undefined,
  );
  const envelope = Envelope.safeParse(json.ok ? json.value : undefined);
  if (!envelope.success && status === 200) return err(badAnswer(request, { status }));
  const listed = envelope.success ? (envelope.data.errors ?? []) : [];
  const data = envelope.success ? envelope.data.data : undefined;
  if (status === 200 && listed.length === 0 && data !== undefined && data !== null) return ok(data);
  return err(linearFailure(request, { status, headers, errors: listed }));
}
