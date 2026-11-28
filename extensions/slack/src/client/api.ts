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
import { z } from 'zod';
import { errors } from '../error';
import { badAnswer, notSent, slackFailure, unanswered, type Call } from './mapping';

/** Slack's Web API; every call goes here and nowhere else. */
export const slackApi = 'https://slack.com/api';

/** How long one call may take before it is abandoned. */
const timeoutMilliseconds = 15_000;

/** The largest answer body read; a bigger one is a bad answer. */
export const maximumBytes = 4_194_304;

/** One Slack Web API call: a read with a query, or a write with a JSON body. */
export interface SlackRequest {
  readonly fetch: Fetcher;
  readonly token: Secret;
  readonly method: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: object;
  readonly target: string | undefined;
}

const Accepted = z.looseObject({ ok: z.literal(true) });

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
 * Builds the URL and request of a call; a read is a GET with its query, a write a JSON POST; the only place the token is revealed.
 * @param request The call.
 * @param signal Cancels the call; a timeout is added.
 * @returns The URL and the request.
 */
function prepared(request: SlackRequest, signal: AbortSignal): readonly [string, RequestInit] {
  const query = new URLSearchParams(request.query).toString();
  const url = `${slackApi}/${request.method}${query === '' ? '' : `?${query}`}`;
  const write = request.body !== undefined;
  const headers = {
    authorization: `Bearer ${request.token.reveal()}`,
    ...(write ? { 'content-type': 'application/json; charset=utf-8' } : {}),
  };
  const init: RequestInit = {
    method: write ? 'POST' : 'GET',
    redirect: 'manual',
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMilliseconds)]),
    ...(write ? { body: JSON.stringify(request.body) } : {}),
  };
  return [url, init];
}

/**
 * Sends one Slack Web API call, once, with a timeout and a size cap; a redirect comes back as a failure, never followed.
 * @param request The call.
 * @param signal Cancels the call; an aborted signal sends nothing.
 * @returns Slack's answer when it says `ok: true`, or the classified failure.
 */
export async function slack(
  request: SlackRequest,
  signal: AbortSignal,
): Promise<Result<z.output<typeof Accepted>, ProviderError>> {
  const call: Call = {
    operation: request.method,
    target: request.target,
    read: request.body === undefined,
  };
  if (signal.aborted) {
    const found = problem(errors, 'error_slack_unavailable', { operation: call.operation });
    return err(notSent(found, call, signal.reason));
  }
  const [url, init] = prepared(request, signal);
  const sent = await fromPromise(
    () => request.fetch(url, init),
    (thrown) => thrown,
  );
  if (!sent.ok) return err(unanswered(call, sent.error));
  const { status, headers } = sent.value;
  const text = await boundedText(sent.value);
  if (!text.ok) {
    const { lost, cause } = text.error;
    return err(lost ? unanswered(call, cause) : badAnswer(call, { status, reason: cause }));
  }
  const json = fromThrowing(
    (): unknown => JSON.parse(text.value),
    () => undefined,
  );
  const body = json.ok ? json.value : undefined;
  if (status !== 200) return err(slackFailure(call, { status, headers, body }));
  const accepted = Accepted.safeParse(body);
  if (accepted.success) return ok(accepted.data);
  const refusal = z.object({ ok: z.literal(false) }).safeParse(body);
  return err(
    refusal.success ? slackFailure(call, { status, headers, body }) : badAnswer(call, { status }),
  );
}
