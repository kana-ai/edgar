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

type MappedCode =
  | 'error_google_logging_unauthenticated'
  | 'error_google_logging_denied'
  | 'error_google_logging_rate_limited'
  | 'error_google_logging_invalid'
  | 'error_google_logging_not_found'
  | 'error_google_logging_unavailable';

const codeRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    RESOURCE_EXHAUSTED: {
      code: 'error_google_logging_rate_limited',
      retry: 'temporary',
      progress: 'refused',
    },
    UNAUTHENTICATED: {
      code: 'error_google_logging_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    PERMISSION_DENIED: {
      code: 'error_google_logging_denied',
      retry: 'permanent',
      progress: 'refused',
    },
    INVALID_ARGUMENT: {
      code: 'error_google_logging_invalid',
      retry: 'permanent',
      progress: 'refused',
    },
    NOT_FOUND: { code: 'error_google_logging_not_found', retry: 'permanent', progress: 'refused' },
    UNAVAILABLE: {
      code: 'error_google_logging_unavailable',
      retry: 'temporary',
      progress: 'bad_answer',
    },
    INTERNAL: {
      code: 'error_google_logging_unavailable',
      retry: 'temporary',
      progress: 'bad_answer',
    },
    DEADLINE_EXCEEDED: {
      code: 'error_google_logging_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
    invalid_grant: {
      code: 'error_google_logging_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    invalid_client: {
      code: 'error_google_logging_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    unauthorized_client: {
      code: 'error_google_logging_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    invalid_scope: { code: 'error_google_logging_denied', retry: 'permanent', progress: 'refused' },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

const statusRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '400': { code: 'error_google_logging_invalid', retry: 'permanent', progress: 'refused' },
    '401': {
      code: 'error_google_logging_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    '403': { code: 'error_google_logging_denied', retry: 'permanent', progress: 'refused' },
    '404': { code: 'error_google_logging_not_found', retry: 'permanent', progress: 'refused' },
    '429': { code: 'error_google_logging_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_google_logging_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_google_logging_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_google_logging_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_google_logging_unavailable',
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
  const where = {
    provider: 'google-cloud-logging',
    operation: call.operation,
    target: call.target,
  };
  return { ...found, ...facts, ...where };
}

/**
 * Classifies a failed Google answer: the vendor status or OAuth error first, then the HTTP status; anything else is unexpected and permanent.
 * @param call The call that failed.
 * @param status The HTTP status.
 * @param vendorCode The google.rpc status, such as RESOURCE_EXHAUSTED, or the OAuth error, such as invalid_grant.
 * @param cause The status and the vendor's error, never a token.
 * @returns The provider error.
 */
export function googleFailure(
  call: Call,
  status: number,
  vendorCode: string | undefined,
  cause: unknown,
): ProviderError {
  const row =
    (vendorCode === undefined ? undefined : codeRows.get(vendorCode)) ??
    statusRows.get(String(status));
  if (row === undefined) {
    const found = problem(errors, 'error_google_logging_unexpected', {
      operation: call.operation,
      status,
      code: vendorCode ?? 'none',
    });
    return provider(found, call, { retry: 'permanent', progress: 'bad_answer', vendorCode, cause });
  }
  const found = problem(errors, row.code, { operation: call.operation });
  return provider(found, call, { retry: row.retry, progress: row.progress, vendorCode, cause });
}

/**
 * Builds the failure of a call that got no answer: a network error, a timeout, or the host's refusal to send it.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The refusal when the host refused the fetch, otherwise unavailable and temporary.
 */
export function unanswered(call: Call, cause: unknown): ProviderError {
  if (cause instanceof Error && '_tag' in cause && cause._tag === 'fetch_refused') {
    const refused = problem(errors, 'error_google_logging_fetch_refused', {
      operation: call.operation,
    });
    return provider(refused, call, {
      retry: 'permanent',
      progress: 'not_sent',
      vendorCode: undefined,
      cause,
    });
  }
  const found = problem(errors, 'error_google_logging_unavailable', { operation: call.operation });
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
  const found = problem(errors, 'error_google_logging_bad_answer', { operation: call.operation });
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
