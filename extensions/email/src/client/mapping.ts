import {
  badAnswerError,
  notSentError,
  problem,
  providerError,
  retryAtOf,
  unansweredError,
  type MappingRow,
  type Problem,
  type ProviderError,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** What a call is about: its operation and the addresses it goes to. */
export interface Call {
  readonly operation: string;
  readonly target: string | undefined;
}

/** A failed answer: its status and its JSON body, when it had one. */
export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

type MappedCode =
  | 'error_email_unauthenticated'
  | 'error_email_denied'
  | 'error_email_invalid'
  | 'error_email_rate_limited'
  | 'error_email_unavailable'
  | 'error_email_redirected';

const refused = (code: MappedCode): MappingRow<MappedCode> => ({
  code,
  retry: 'permanent',
  progress: 'refused',
});

/** SendGrid's mail send answers a failure by HTTP status only, so this table keys on the status, a redirect and a server fault by their class; a 5xx stays temporary, so a mail SendGrid took before it failed can arrive twice. */
const rows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '3xx': refused('error_email_redirected'),
    '400': refused('error_email_invalid'),
    '401': refused('error_email_unauthenticated'),
    '403': refused('error_email_denied'),
    '413': refused('error_email_invalid'),
    '429': { code: 'error_email_rate_limited', retry: 'temporary', progress: 'refused' },
    '5xx': { code: 'error_email_unavailable', retry: 'temporary', progress: 'sent_without_answer' },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

/** The error body SendGrid sends with a failure. */
const Refusal = z.object({
  errors: z
    .array(
      z.object({
        message: z.string().max(2000).nullable().optional(),
        field: z.string().max(200).nullable().optional(),
        help: z.unknown().optional(),
      }),
    )
    .max(50),
});

/**
 * Picks the row key of a status: a redirect and a server fault by class, otherwise the status itself.
 * @param status The HTTP status.
 * @returns The key into the mapping table.
 */
function keyOf(status: number): string {
  if (status >= 300 && status < 400) return '3xx';
  if (status >= 500) return '5xx';
  return String(status);
}

/**
 * Reads when SendGrid's rate limit resets: Retry-After, then its reset time in Unix seconds.
 * @param headers The answer's headers.
 * @returns The reset time, or undefined when SendGrid gave none.
 */
function resetOf(headers: Headers): Date | undefined {
  const after = retryAtOf(headers, Date.now());
  if (after !== undefined) return after;
  const at = Number(headers.get('x-ratelimit-reset') ?? Number.NaN);
  return Number.isFinite(at) && at > 0 ? new Date(at * 1000) : undefined;
}

/**
 * Classifies a failed SendGrid answer; anything unclassified is the named unexpected fallback, permanent.
 * @param call The call that failed.
 * @param answer The status and body.
 * @returns The provider error, with the raw status as its vendor code and SendGrid's errors in its cause.
 */
export function sendgridFailure(call: Call, answer: Answer): ProviderError {
  const parsed = Refusal.safeParse(answer.body);
  const vendorCode = String(answer.status);
  const cause = { status: answer.status, body: parsed.success ? parsed.data : undefined };
  const row = rows.get(keyOf(answer.status));
  if (row === undefined) {
    const found = problem(errors, 'error_email_unexpected', {
      operation: call.operation,
      status: vendorCode,
    });
    return providerError('sendgrid', found, call, {
      retry: 'permanent',
      progress: 'bad_answer',
      vendorCode,
      cause,
    });
  }
  const found = problem(errors, row.code, { operation: call.operation });
  const retryAt = resetOf(answer.headers);
  return providerError('sendgrid', found, call, {
    retry: row.retry,
    progress: row.progress,
    vendorCode,
    cause,
    retryAt,
  });
}

/**
 * Builds the failure of a call that got no answer: a network error, a timeout, or the host's refusal to send it.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The refusal when the host refused the fetch, otherwise unavailable and maybe sent, permanent since a mail is no read.
 */
export function unanswered(call: Call, cause: unknown): ProviderError {
  const operation = call.operation;
  return unansweredError('sendgrid', call, cause, {
    refused: problem(errors, 'error_email_fetch_refused', { operation }),
    unavailable: problem(errors, 'error_email_unavailable', { operation }),
    retry: 'permanent',
  });
}

/**
 * Builds the failure of an answer whose body cannot be read.
 * @param call The call.
 * @param cause Why the body was refused.
 * @returns A permanent bad answer.
 */
export function badAnswer(call: Call, cause: unknown): ProviderError {
  const found = problem(errors, 'error_email_bad_answer', { operation: call.operation });
  return badAnswerError('sendgrid', found, call, cause);
}

/**
 * Builds the failure of a call Edgar did not send.
 * @param found The problem that stopped it.
 * @param call The call.
 * @param cause The detail, if any.
 * @returns A permanent, unsent failure.
 */
export function notSent(found: Problem, call: Call, cause?: unknown): ProviderError {
  return notSentError('sendgrid', found, call, cause);
}
