import {
  problem,
  type MappingRow,
  type Problem,
  type Progress,
  type ProviderError,
  type Retry,
} from '@edgar/core';
import { z } from 'zod';
import { errors } from '../error';

/** What a call is about: its Slack method, its target and whether it only reads. */
export interface Call {
  readonly operation: string;
  readonly target: string | undefined;
  readonly read: boolean;
}

/** A failed answer: its status, its headers and its JSON body, when it had one. */
export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

type MappedCode =
  | 'error_slack_unauthenticated'
  | 'error_slack_denied'
  | 'error_slack_not_found'
  | 'error_slack_invalid'
  | 'error_slack_rate_limited'
  | 'error_slack_unavailable'
  | 'error_slack_redirected';

const refused = (code: MappedCode): MappingRow<MappedCode> => ({
  code,
  retry: 'permanent',
  progress: 'refused',
});

/** Slack answers 200 with `ok: false` and an error string; this table keys on that string, and on the HTTP status Slack sends for a redirect, a rate limit or a server fault. */
const rows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '3xx': refused('error_slack_redirected'),
    '429': { code: 'error_slack_rate_limited', retry: 'temporary', progress: 'refused' },
    '5xx': { code: 'error_slack_unavailable', retry: 'temporary', progress: 'sent_without_answer' },
    ratelimited: { code: 'error_slack_rate_limited', retry: 'temporary', progress: 'refused' },
    rate_limited: { code: 'error_slack_rate_limited', retry: 'temporary', progress: 'refused' },
    internal_error: {
      code: 'error_slack_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
    fatal_error: {
      code: 'error_slack_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
    service_unavailable: {
      code: 'error_slack_unavailable',
      retry: 'temporary',
      progress: 'refused',
    },
    invalid_auth: refused('error_slack_unauthenticated'),
    not_authed: refused('error_slack_unauthenticated'),
    account_inactive: refused('error_slack_unauthenticated'),
    token_revoked: refused('error_slack_unauthenticated'),
    token_expired: refused('error_slack_unauthenticated'),
    missing_scope: refused('error_slack_denied'),
    not_allowed_token_type: refused('error_slack_denied'),
    no_permission: refused('error_slack_denied'),
    restricted_action: refused('error_slack_denied'),
    not_in_channel: refused('error_slack_denied'),
    is_archived: refused('error_slack_denied'),
    ekm_access_denied: refused('error_slack_denied'),
    channel_not_found: refused('error_slack_not_found'),
    thread_not_found: refused('error_slack_not_found'),
    message_not_found: refused('error_slack_not_found'),
    msg_too_long: refused('error_slack_invalid'),
    no_text: refused('error_slack_invalid'),
    invalid_arguments: refused('error_slack_invalid'),
    invalid_blocks: refused('error_slack_invalid'),
    invalid_metadata_format: refused('error_slack_invalid'),
    invalid_metadata_schema: refused('error_slack_invalid'),
    metadata_too_large: refused('error_slack_invalid'),
    invalid_cursor: refused('error_slack_invalid'),
    invalid_ts_latest: refused('error_slack_invalid'),
    invalid_ts_oldest: refused('error_slack_invalid'),
    invalid_thread_ts: refused('error_slack_invalid'),
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

/** The error envelope Slack sends with `ok: false`. */
const Refusal = z.object({
  ok: z.literal(false),
  error: z.string().max(200),
  needed: z.string().max(500).optional(),
  provided: z.string().max(2000).optional(),
  warning: z.string().max(500).optional(),
});

/**
 * Builds a provider error from a problem and the facts of the call.
 * @param found The problem a person reads.
 * @param call The call that failed.
 * @param facts The retry state, how far the request got, the vendor code and the original.
 * @returns The provider error.
 */
function provider(
  found: Problem,
  call: Call,
  facts: {
    readonly retry: Retry;
    readonly progress: Progress;
    readonly vendorCode: string | undefined;
    readonly cause: unknown;
  },
): ProviderError {
  return { ...found, ...facts, provider: 'slack', operation: call.operation, target: call.target };
}

/**
 * Picks the row key of an answer: a redirect, a rate limit or a server fault by status, otherwise Slack's error string.
 * @param status The HTTP status.
 * @param error Slack's error string, when the body had one.
 * @returns The key into the mapping table.
 */
function keyOf(status: number, error: string | undefined): string {
  if (status >= 300 && status < 400) return '3xx';
  if (status === 429) return '429';
  if (status >= 500) return '5xx';
  return error ?? String(status);
}

/**
 * Reads when a rate limit resets from Slack's Retry-After header.
 * @param headers The answer's headers.
 * @returns The reset time in ISO form, or words saying it is unknown.
 */
function resetOf(headers: Headers): string {
  const after = Number(headers.get('retry-after') ?? Number.NaN);
  return Number.isFinite(after) && after >= 0
    ? new Date(Date.now() + after * 1000).toISOString()
    : 'an unknown time';
}

/**
 * Classifies a failed Slack answer; anything unclassified is the named unexpected fallback, permanent.
 * @param call The call that failed.
 * @param answer The status, headers and body.
 * @returns The provider error; a temporary row stays temporary for a write only when Slack refused it.
 */
export function slackFailure(call: Call, answer: Answer): ProviderError {
  const parsed = Refusal.safeParse(answer.body);
  const error = parsed.success ? parsed.data.error : undefined;
  const vendorCode = error ?? String(answer.status);
  const cause = { status: answer.status, body: parsed.success ? parsed.data : undefined };
  const row = rows.get(keyOf(answer.status, error));
  if (row === undefined) {
    const found = problem(errors, 'error_slack_unexpected', {
      operation: call.operation,
      code: vendorCode,
    });
    return provider(found, call, { retry: 'permanent', progress: 'bad_answer', vendorCode, cause });
  }
  const unsafe = row.retry === 'temporary' && !call.read && row.progress !== 'refused';
  const found = problem(errors, row.code, {
    operation: call.operation,
    reset: resetOf(answer.headers),
  });
  const retry = unsafe ? 'permanent' : row.retry;
  return provider(found, call, { retry, progress: row.progress, vendorCode, cause });
}

/**
 * Builds the failure of a call that got no answer: a network error, a timeout, or the host's refusal to send it.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The refusal when the host refused the fetch, otherwise unavailable and maybe sent, temporary only for a read.
 */
export function unanswered(call: Call, cause: unknown): ProviderError {
  if (cause instanceof Error && '_tag' in cause && cause._tag === 'fetch_refused') {
    const found = problem(errors, 'error_slack_fetch_refused', { operation: call.operation });
    return notSent(found, call, cause);
  }
  const found = problem(errors, 'error_slack_unavailable', { operation: call.operation });
  return provider(found, call, {
    retry: call.read ? 'temporary' : 'permanent',
    progress: 'sent_without_answer',
    vendorCode: undefined,
    cause,
  });
}

/**
 * Builds the failure of an answer whose body cannot be read or has the wrong shape.
 * @param call The call.
 * @param cause Why the body was refused.
 * @returns A permanent bad answer.
 */
export function badAnswer(call: Call, cause: unknown): ProviderError {
  const found = problem(errors, 'error_slack_bad_answer', { operation: call.operation });
  return provider(found, call, {
    retry: 'permanent',
    progress: 'bad_answer',
    vendorCode: undefined,
    cause,
  });
}

/**
 * Builds the failure of a call Edgar refused to send.
 * @param found The problem that stopped it.
 * @param call The call.
 * @param cause The detail, if any.
 * @returns A permanent, unsent failure.
 */
export function notSent(found: Problem, call: Call, cause?: unknown): ProviderError {
  return provider(found, call, {
    retry: 'permanent',
    progress: 'not_sent',
    vendorCode: undefined,
    cause,
  });
}
