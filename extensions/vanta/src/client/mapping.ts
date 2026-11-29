import {
  problem,
  type MappingRow,
  type Problem,
  type Progress,
  type ProviderError,
  type Retry,
} from '@edgar/core';
import { errors } from '../error';

/** What a call is about: its operation and its target. Every call reads, asks for a token or deactivates, which is safe to repeat, so a temporary row stays temporary. */
export interface Call {
  readonly operation: string;
  readonly target: string | undefined;
}

/** A failed answer: its status, the OAuth error it named, when its rate limit lifts, and what to keep as the cause. */
export interface Failed {
  readonly status: number;
  readonly vendorCode: string | undefined;
  readonly reset: number | undefined;
  readonly cause: unknown;
}

/** How one vendor's failures are built: a refused answer, a call held back, one with no answer and one whose body cannot be read. */
export interface Vendor {
  readonly failure: (call: Call, failed: Failed) => ProviderError;
  readonly held: (call: Call, reset: number) => ProviderError;
  readonly unanswered: (call: Call, cause: unknown) => ProviderError;
  readonly badAnswer: (call: Call, cause: unknown) => ProviderError;
}

/** The longest Retry-After Edgar honours; a longer one is cut to this. */
const longestWaitMilliseconds = 3_600_000;

type MappedCode =
  | 'error_vanta_unauthenticated'
  | 'error_vanta_denied'
  | 'error_vanta_rate_limited'
  | 'error_vanta_invalid'
  | 'error_vanta_not_found'
  | 'error_vanta_unavailable'
  | 'error_vanta_redirected';

const codeRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    invalid_client: {
      code: 'error_vanta_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    invalid_request: { code: 'error_vanta_invalid', retry: 'permanent', progress: 'refused' },
    invalid_scope: { code: 'error_vanta_denied', retry: 'permanent', progress: 'refused' },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

const statusRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '3xx': { code: 'error_vanta_redirected', retry: 'permanent', progress: 'refused' },
    '400': { code: 'error_vanta_invalid', retry: 'permanent', progress: 'refused' },
    '401': { code: 'error_vanta_unauthenticated', retry: 'permanent', progress: 'refused' },
    '403': { code: 'error_vanta_denied', retry: 'permanent', progress: 'refused' },
    '404': { code: 'error_vanta_not_found', retry: 'permanent', progress: 'refused' },
    '429': { code: 'error_vanta_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_vanta_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_vanta_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_vanta_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_vanta_unavailable',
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
  return { ...found, ...facts, provider: 'vanta', operation: call.operation, target: call.target };
}

/**
 * Reads when a refused call may be sent again from its Retry-After header, seconds or an HTTP date, or else from a spent rate limit's reset time in epoch seconds, as GitHub sends it; at most an hour away.
 * @param headers The answer's headers.
 * @param now The time the answer came, in milliseconds.
 * @returns The time in milliseconds, or undefined when the headers say nothing readable.
 */
export function resetOf(headers: Headers, now: number): number | undefined {
  const text = headers.get('retry-after')?.trim() ?? '';
  const spent = headers.get('x-ratelimit-remaining')?.trim() === '0';
  const epoch = headers.get('x-ratelimit-reset')?.trim() ?? '';
  if (text === '' && spent && /^[0-9]{1,12}$/.test(epoch))
    return Math.min(Math.max(Number(epoch) * 1000, now), now + longestWaitMilliseconds);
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
 * Classifies a failed Vanta answer: the OAuth error first, then the HTTP status; anything else is unexpected and permanent.
 * @param call The call that failed.
 * @param failed The status, the vendor code, the reset and the cause.
 * @returns The provider error.
 */
export function vantaFailure(call: Call, failed: Failed): ProviderError {
  const { status, vendorCode, cause } = failed;
  const row =
    (vendorCode === undefined ? undefined : codeRows.get(vendorCode)) ??
    statusRows.get(statusKey(status));
  if (row === undefined) {
    const found = problem(errors, 'error_vanta_unexpected', {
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
 * Builds the failure of a call held back because Vanta's last Retry-After has not passed yet.
 * @param call The call.
 * @param reset When calls may be sent again, in milliseconds.
 * @returns A temporary rate limit, never sent.
 */
function held(call: Call, reset: number): ProviderError {
  const found = problem(errors, 'error_vanta_rate_limited', {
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
function unanswered(call: Call, cause: unknown): ProviderError {
  if (cause instanceof Error && '_tag' in cause && cause._tag === 'fetch_refused') {
    const refused = problem(errors, 'error_vanta_fetch_refused', { operation: call.operation });
    return provider(refused, call, {
      retry: 'permanent',
      progress: 'not_sent',
      vendorCode: undefined,
      cause,
    });
  }
  const found = problem(errors, 'error_vanta_unavailable', { operation: call.operation });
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
  const found = problem(errors, 'error_vanta_bad_answer', { operation: call.operation });
  return provider(found, call, {
    retry: 'permanent',
    progress: 'bad_answer',
    vendorCode: undefined,
    cause,
  });
}

/**
 * Builds the failure of a write Vanta will not let this application make: the token lacks the write scope, or Vanta forbade the call.
 * @param call The write.
 * @param progress not_sent when the token lacks the scope, refused when Vanta forbade the call.
 * @returns A permanent refusal.
 */
export function refusedWrite(call: Call, progress: 'not_sent' | 'refused'): ProviderError {
  const found = problem(errors, 'error_vanta_write_refused', { operation: call.operation });
  return provider(found, call, {
    retry: 'permanent',
    progress,
    vendorCode: undefined,
    cause: undefined,
  });
}

/**
 * Builds a permanent failure, never sent, from a problem the extension found itself.
 * @param found The problem.
 * @param call The call it stopped.
 * @returns The provider error.
 */
export function notSent(found: Problem, call: Call): ProviderError {
  return provider(found, call, {
    retry: 'permanent',
    progress: 'not_sent',
    vendorCode: undefined,
    cause: undefined,
  });
}

/** How Vanta's failures are built. */
export const vantaVendor: Vendor = { failure: vantaFailure, held, unanswered, badAnswer };
