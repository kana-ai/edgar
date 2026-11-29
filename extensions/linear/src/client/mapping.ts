import {
  problem,
  retryAtOf,
  type MappingRow,
  type Problem,
  type Progress,
  type ProviderError,
  type Retry,
} from '@edgar/core';
import { errors } from '../error';

/** What a call is about: its operation, its target and whether it only reads. */
export interface Call {
  readonly operation: string;
  readonly target: string | undefined;
  readonly read: boolean;
}

/** One error Linear listed in a GraphQL answer. */
interface VendorError {
  readonly message?: string | undefined;
  readonly extensions?: { readonly code?: string | undefined } | undefined;
}

/** A failed answer: its status, its headers and the errors it listed. */
export interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly errors: readonly VendorError[];
}

type MappedCode =
  | 'error_linear_unauthenticated'
  | 'error_linear_denied'
  | 'error_linear_rate_limited'
  | 'error_linear_invalid'
  | 'error_linear_unavailable'
  | 'error_linear_redirected';

const codeRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    RATELIMITED: { code: 'error_linear_rate_limited', retry: 'temporary', progress: 'refused' },
    AUTHENTICATION_ERROR: {
      code: 'error_linear_unauthenticated',
      retry: 'permanent',
      progress: 'refused',
    },
    GRAPHQL_VALIDATION_FAILED: {
      code: 'error_linear_invalid',
      retry: 'permanent',
      progress: 'refused',
    },
    GRAPHQL_PARSE_FAILED: { code: 'error_linear_invalid', retry: 'permanent', progress: 'refused' },
    INPUT_ERROR: { code: 'error_linear_invalid', retry: 'permanent', progress: 'refused' },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

const statusRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '3xx': { code: 'error_linear_redirected', retry: 'permanent', progress: 'refused' },
    '400': { code: 'error_linear_invalid', retry: 'permanent', progress: 'refused' },
    '401': { code: 'error_linear_unauthenticated', retry: 'permanent', progress: 'refused' },
    '403': { code: 'error_linear_denied', retry: 'permanent', progress: 'refused' },
    '429': { code: 'error_linear_rate_limited', retry: 'temporary', progress: 'refused' },
    '500': { code: 'error_linear_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_linear_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_linear_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_linear_unavailable',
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
    readonly retryAt?: Date | undefined;
  },
): ProviderError {
  return { ...found, ...facts, provider: 'linear', operation: call.operation, target: call.target };
}

/**
 * Reads when a rate limit resets from Linear's headers: Retry-After, then the requests reset in milliseconds.
 * @param headers The answer's headers.
 * @returns The reset time, or undefined when Linear gave none.
 */
function resetOf(headers: Headers): Date | undefined {
  const after = retryAtOf(headers, Date.now());
  if (after !== undefined) return after;
  const at = Number(headers.get('x-ratelimit-requests-reset') ?? Number.NaN);
  return Number.isFinite(at) && at > 0 ? new Date(at) : undefined;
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
 * Classifies a failed Linear answer: the GraphQL code first, then the HTTP status; anything else is unexpected and permanent.
 * @param call The call that failed.
 * @param answer The status, headers and listed errors.
 * @returns The provider error; a temporary row stays temporary for a write only when Linear refused it.
 */
export function linearFailure(call: Call, answer: Answer): ProviderError {
  const vendorCode = answer.errors.find((error) => error.extensions?.code !== undefined)?.extensions
    ?.code;
  const cause = { status: answer.status, errors: answer.errors.slice(0, 5) };
  const row =
    (vendorCode === undefined ? undefined : codeRows.get(vendorCode)) ??
    (answer.status === 200 ? undefined : statusRows.get(statusKey(answer.status)));
  if (row === undefined) {
    const found = problem(errors, 'error_linear_unexpected', {
      operation: call.operation,
      status: answer.status,
      code: vendorCode ?? 'none',
    });
    return provider(found, call, { retry: 'permanent', progress: 'bad_answer', vendorCode, cause });
  }
  const unsafe = row.retry === 'temporary' && !call.read && row.progress !== 'refused';
  const retryAt = resetOf(answer.headers);
  const found = problem(errors, row.code, {
    operation: call.operation,
    reset: retryAt?.toISOString() ?? 'an unknown time',
  });
  return provider(found, call, {
    retry: unsafe ? 'permanent' : row.retry,
    progress: row.progress,
    vendorCode,
    cause,
    retryAt,
  });
}

/** The row of a fetch the host refused before sending: an undeclared or non-https host, a bug never worth retrying. */
const refusedRow = {
  code: 'error_linear_fetch_refused',
  retry: 'permanent',
  progress: 'not_sent',
} as const satisfies MappingRow<'error_linear_fetch_refused'>;

/**
 * Builds the failure of a call that got no answer: a network error, a timeout, or the host's refusal to send it.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @returns The refusal when the host refused the fetch, otherwise unavailable, temporary only for a read.
 */
export function unanswered(call: Call, cause: unknown): ProviderError {
  if (cause instanceof Error && '_tag' in cause && cause._tag === 'fetch_refused') {
    const refused = problem(errors, refusedRow.code, { operation: call.operation });
    const { retry, progress } = refusedRow;
    return provider(refused, call, { retry, progress, vendorCode: undefined, cause });
  }
  const found = problem(errors, 'error_linear_unavailable', { operation: call.operation });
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
  const found = problem(errors, 'error_linear_bad_answer', { operation: call.operation });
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
