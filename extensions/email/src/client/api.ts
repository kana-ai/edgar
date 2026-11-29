import {
  err,
  fromPromise,
  fromThrowing,
  ok,
  problem,
  type Fetcher,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { errors } from '../error';
import { badAnswer, notSent, sendgridFailure, unanswered, type Call } from './mapping';

/** SendGrid's mail send endpoint; every call goes here and nowhere else. */
export const mailSend = 'https://api.sendgrid.com/v3/mail/send';

/** How long one call may take before it is abandoned. */
const timeoutMilliseconds = 15_000;

/** The largest answer body read; SendGrid answers a mail with an empty body or a short error list, so a bigger one is a bad answer. */
export const maximumBytes = 65_536;

/** One mail send: the key, the host's fetcher, the JSON body and the addresses it goes to. */
export interface SendRequest {
  readonly fetch: Fetcher;
  readonly key: Secret;
  readonly body: object;
  readonly target: string | undefined;
}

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
 * Builds the request of a mail send; the only place the key is revealed.
 * @param request The call.
 * @param signal Cancels the call; a timeout is added.
 * @returns The request.
 */
function prepared(request: SendRequest, signal: AbortSignal): RequestInit {
  return {
    method: 'POST',
    redirect: 'manual',
    headers: {
      authorization: `Bearer ${request.key.reveal()}`,
      'content-type': 'application/json',
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
    body: JSON.stringify(request.body),
  };
}

/**
 * Sends one mail through SendGrid, once, with a timeout and a size cap; a redirect comes back as a failure, never followed.
 * @param request The call.
 * @param signal Cancels the call; an aborted signal sends nothing.
 * @returns Nothing once SendGrid accepted the mail with a 202, or the classified failure.
 */
export async function sendgrid(
  request: SendRequest,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const call: Call = { operation: 'mail.send', target: request.target };
  if (signal.aborted) {
    const found = problem(errors, 'error_email_unavailable', { operation: call.operation });
    return err(notSent(found, call, signal.reason));
  }
  const sent = await fromPromise(
    () => request.fetch(mailSend, prepared(request, signal)),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(unanswered(call, sent.error));
  const status = sent.value.status;
  if (status === 202) return ok(undefined);
  const text = await boundedText(sent.value);
  if (!text.ok) {
    const { lost, cause } = text.error;
    return err(lost ? unanswered(call, cause) : badAnswer(call, { status, reason: cause }));
  }
  const json = fromThrowing(
    (): unknown => JSON.parse(text.value),
    () => undefined,
  );
  return err(
    sendgridFailure(call, {
      status,
      headers: sent.value.headers,
      body: json.ok ? json.value : undefined,
    }),
  );
}
