import {
  problem,
  type MappingRow,
  type Problem,
  type Progress,
  type ProviderError,
  type Retry,
} from '@edgar/core';
import { errors } from '../error';

/** What a call is about: its operation and its target. Every call only reads, so a temporary row stays temporary. */
export interface Call {
  readonly operation: string;
  readonly target: string | undefined;
}

/** A failed answer: its status, the error code it named, when its rate limit lifts, and what to keep as the cause. */
export interface Failed {
  readonly status: number;
  readonly vendorCode: string | undefined;
  readonly reset: number | undefined;
  readonly cause: unknown;
}

/** The longest Retry-After Edgar honours; a longer one is cut to this. */
const longestWaitMilliseconds = 3_600_000;

type MappedCode =
  | 'error_uptimerobot_unauthenticated'
  | 'error_uptimerobot_denied'
  | 'error_uptimerobot_rate_limited'
  | 'error_uptimerobot_invalid'
  | 'error_uptimerobot_not_found'
  | 'error_uptimerobot_unavailable'
  | 'error_uptimerobot_redirected';

const codeRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '000-003': { code: 'error_uptimerobot_denied', retry: 'permanent', progress: 'refused' },
    '000-004': { code: 'error_uptimerobot_not_found', retry: 'permanent', progress: 'refused' },
    '000-005': {
      code: 'error_uptimerobot_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    '000-006': { code: 'error_uptimerobot_denied', retry: 'permanent', progress: 'refused' },
    '000-012': { code: 'error_uptimerobot_invalid', retry: 'permanent', progress: 'refused' },
    '000-014': { code: 'error_uptimerobot_rate_limited', retry: 'temporary', progress: 'refused' },
    '000-015': {
      code: 'error_uptimerobot_unavailable',
      retry: 'temporary',
      progress: 'bad_answer',
    },
    '000-017': {
      code: 'error_uptimerobot_unavailable',
      retry: 'temporary',
      progress: 'bad_answer',
    },
    '000-018': {
      code: 'error_uptimerobot_unavailable',
      retry: 'temporary',
      progress: 'bad_answer',
    },
    '000-019': {
      code: 'error_uptimerobot_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
    '003-005': {
      code: 'error_uptimerobot_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    '003-008': { code: 'error_uptimerobot_denied', retry: 'permanent', progress: 'refused' },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

const statusRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '3xx': { code: 'error_uptimerobot_redirected', retry: 'permanent', progress: 'refused' },
    '400': { code: 'error_uptimerobot_invalid', retry: 'permanent', progress: 'refused' },
    '401': { code: 'error_uptimerobot_unauthenticated', retry: 'permanent', progress: 'refused' },
    '403': { code: 'error_uptimerobot_denied', retry: 'permanent', progress: 'refused' },
    '404': { code: 'error_uptimerobot_not_found', retry: 'permanent', progress: 'refused' },
    '429': { code: 'error_uptimerobot_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_uptimerobot_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_uptimerobot_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_uptimerobot_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_uptimerobot_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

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
  return {
    ...found,
    ...facts,
    provider: 'uptimerobot',
    operation: call.operation,
    target: call.target,
  };
}

/**
 * Reads when a refused call may be sent again from its Retry-After header: seconds or an HTTP date, at most an hour away.
 * @param headers The answer's headers.
 * @param now The time the answer came, in milliseconds.
 * @returns The time in milliseconds, or undefined when the header is missing or unreadable.
 */
export function resetOf(headers: Headers, now: number): number | undefined {
  const text = headers.get('retry-after')?.trim() ?? '';
  if (text === '') return undefined;
  const at = /^[0-9]+$/.test(text) ? now + Number(text) * 1000 : Date.parse(text);
  if (!Number.isFinite(at)) return undefined;
  return Math.min(Math.max(at, now), now + longestWaitMilliseconds);
}

/**
 * Writes a reset time for a person.
 * @param reset The time in milliseconds, if known.
 * @returns The time in ISO form, or words saying it is unknown.
 */
function resetText(reset: number | undefined): string {
  return reset === undefined ? 'an unknown time' : new Date(reset).toISOString();
}

/**
 * Picks the status row key of an answer: any 3xx is a redirect.
 * @param status The HTTP status.
 * @returns The key into the status table.
 */
function statusKey(status: number): string {
  return status >= 300 && status < 400 ? '3xx' : String(status);
}

/**
 * Classifies a failed UptimeRobot answer: its stable error code first, then the HTTP status, as UptimeRobot asks for a code it does not list; anything else is unexpected and permanent. Code 000-013 is left to the status, since it also comes with a 413 or a 415.
 * @param call The call that failed.
 * @param failed The status, the vendor code, the reset and the cause.
 * @returns The provider error.
 */
export function uptimeFailure(call: Call, failed: Failed): ProviderError {
  const { status, vendorCode, cause } = failed;
  const row =
    (vendorCode === undefined ? undefined : codeRows.get(vendorCode)) ??
    statusRows.get(statusKey(status));
  if (row === undefined) {
    const found = problem(errors, 'error_uptimerobot_unexpected', {
      operation: call.operation,
      status,
      code: vendorCode ?? 'none',
    });
    return provider(found, call, { retry: 'permanent', progress: 'bad_answer', vendorCode, cause });
  }
  const found = problem(errors, row.code, {
    operation: call.operation,
    reset: resetText(failed.reset),
  });
  return provider(found, call, { retry: row.retry, progress: row.progress, vendorCode, cause });
}

/**
 * Builds the failure of a call held back because UptimeRobot's last Retry-After has not passed yet.
 * @param call The call.
 * @param reset When calls may be sent again, in milliseconds.
 * @returns A temporary rate limit, never sent.
 */
export function held(call: Call, reset: number): ProviderError {
  const found = problem(errors, 'error_uptimerobot_rate_limited', {
    operation: call.operation,
    reset: resetText(reset),
  });
  return provider(found, call, {
    retry: 'temporary',
    progress: 'not_sent',
    vendorCode: undefined,
    cause: undefined,
  });
}

/**
 * Builds the failure of a call that got no answer: a network error, a timeout, or the host's refusal to send it.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The refusal when the host refused the fetch, otherwise unavailable and temporary.
 */
export function unanswered(call: Call, cause: unknown): ProviderError {
  if (cause instanceof Error && '_tag' in cause && cause._tag === 'fetch_refused') {
    const refused = problem(errors, 'error_uptimerobot_fetch_refused', {
      operation: call.operation,
    });
    return provider(refused, call, {
      retry: 'permanent',
      progress: 'not_sent',
      vendorCode: undefined,
      cause,
    });
  }
  const found = problem(errors, 'error_uptimerobot_unavailable', { operation: call.operation });
  return provider(found, call, {
    retry: 'temporary',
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
  const found = problem(errors, 'error_uptimerobot_bad_answer', { operation: call.operation });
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
