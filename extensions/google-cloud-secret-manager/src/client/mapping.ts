import {
  FetchRefused,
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

/** The provider name of every failure this extension returns. */
export const provider = 'google-cloud-secret-manager';

type MappedCode =
  | 'error_google_secret_unauthenticated'
  | 'error_google_secret_denied'
  | 'error_google_secret_not_found'
  | 'error_google_secret_version_disabled'
  | 'error_google_secret_invalid'
  | 'error_google_secret_rate_limited'
  | 'error_google_secret_unavailable';

const codeRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    UNAUTHENTICATED: {
      code: 'error_google_secret_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    PERMISSION_DENIED: {
      code: 'error_google_secret_denied',
      retry: 'permanent',
      progress: 'refused',
    },
    NOT_FOUND: { code: 'error_google_secret_not_found', retry: 'permanent', progress: 'refused' },
    FAILED_PRECONDITION: {
      code: 'error_google_secret_version_disabled',
      retry: 'permanent',
      progress: 'refused',
    },
    INVALID_ARGUMENT: {
      code: 'error_google_secret_invalid',
      retry: 'permanent',
      progress: 'refused',
    },
    RESOURCE_EXHAUSTED: {
      code: 'error_google_secret_rate_limited',
      retry: 'temporary',
      progress: 'refused',
    },
    UNAVAILABLE: {
      code: 'error_google_secret_unavailable',
      retry: 'temporary',
      progress: 'bad_answer',
    },
    INTERNAL: {
      code: 'error_google_secret_unavailable',
      retry: 'temporary',
      progress: 'bad_answer',
    },
    DEADLINE_EXCEEDED: {
      code: 'error_google_secret_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

const statusRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '400': { code: 'error_google_secret_invalid', retry: 'permanent', progress: 'refused' },
    '401': { code: 'error_google_secret_unauthenticated', retry: 'permanent', progress: 'refused' },
    '403': { code: 'error_google_secret_denied', retry: 'permanent', progress: 'refused' },
    '404': { code: 'error_google_secret_not_found', retry: 'permanent', progress: 'refused' },
    '429': { code: 'error_google_secret_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_google_secret_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_google_secret_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_google_secret_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_google_secret_unavailable',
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
function failure(
  found: Problem,
  call: Call,
  facts: {
    readonly retry: Retry;
    readonly progress: Progress;
    readonly vendorCode: string | undefined;
    readonly cause: unknown;
  },
): ProviderError {
  return { ...found, ...facts, provider, operation: call.operation, target: call.target };
}

/**
 * Classifies a failed Secret Manager answer: the google.rpc status first, then the HTTP status; anything else is unexpected and permanent.
 * @param call The call that failed.
 * @param status The HTTP status.
 * @param vendorCode The google.rpc status, such as FAILED_PRECONDITION.
 * @param cause The status and the vendor's error, never a token or a value.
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
    const found = problem(errors, 'error_google_secret_unexpected', {
      operation: call.operation,
      status,
      code: vendorCode ?? 'none',
    });
    return failure(found, call, { retry: 'permanent', progress: 'bad_answer', vendorCode, cause });
  }
  const found = problem(errors, row.code, { operation: call.operation });
  return failure(found, call, { retry: row.retry, progress: row.progress, vendorCode, cause });
}

/**
 * Builds the failure of a call that got no answer: a network error, a timeout, or the host's refusal to send it.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The refusal when the host refused the fetch, otherwise unavailable and temporary.
 */
export function unanswered(call: Call, cause: unknown): ProviderError {
  const facts = { vendorCode: undefined, cause };
  if (cause instanceof FetchRefused) {
    const found = problem(errors, 'error_google_secret_fetch_refused', {
      operation: call.operation,
    });
    return failure(found, call, { ...facts, retry: 'permanent', progress: 'not_sent' });
  }
  const found = problem(errors, 'error_google_secret_unavailable', { operation: call.operation });
  return failure(found, call, { ...facts, retry: 'temporary', progress: 'sent_without_answer' });
}

/**
 * Builds the failure of an answer whose body cannot be read or has the wrong shape.
 * @param call The call.
 * @param cause Why the body was refused, never the body.
 * @returns A permanent bad answer.
 */
export function badAnswer(call: Call, cause: unknown): ProviderError {
  const found = problem(errors, 'error_google_secret_bad_answer', { operation: call.operation });
  return failure(found, call, {
    retry: 'permanent',
    progress: 'bad_answer',
    vendorCode: undefined,
    cause,
  });
}

/**
 * Builds a permanent failure that is not Google's: a name refused before any call, or a value refused after one.
 * @param found The problem that stopped it.
 * @param call The call.
 * @param progress How far the request got.
 * @returns A permanent failure with no cause.
 */
export function refusedHere(found: Problem, call: Call, progress: Progress): ProviderError {
  return failure(found, call, {
    retry: 'permanent',
    progress,
    vendorCode: undefined,
    cause: undefined,
  });
}
