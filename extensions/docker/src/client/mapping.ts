import {
  problem,
  type MappingRow,
  type Problem,
  type Progress,
  type ProviderError,
  type Retry,
} from '@edgar/core';
import { errors } from '../error';

/** What a call is about: its operation, its target and the socket it goes through. */
export interface Call {
  readonly operation: string;
  readonly target: string | undefined;
  readonly socket: string;
}

type MappedCode =
  | 'error_docker_invalid'
  | 'error_docker_denied'
  | 'error_docker_unavailable'
  | 'error_docker_socket_denied';

const statusRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    '400': { code: 'error_docker_invalid', retry: 'permanent', progress: 'refused' },
    '403': { code: 'error_docker_denied', retry: 'permanent', progress: 'refused' },
    '500': { code: 'error_docker_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '502': { code: 'error_docker_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '503': { code: 'error_docker_unavailable', retry: 'temporary', progress: 'bad_answer' },
    '504': {
      code: 'error_docker_unavailable',
      retry: 'temporary',
      progress: 'sent_without_answer',
    },
  } as const satisfies Record<string, MappingRow<MappedCode>>),
);

const socketRows: ReadonlyMap<string, MappingRow<MappedCode>> = new Map(
  Object.entries({
    ENOENT: { code: 'error_docker_unavailable', retry: 'temporary', progress: 'not_sent' },
    ECONNREFUSED: { code: 'error_docker_unavailable', retry: 'temporary', progress: 'not_sent' },
    EACCES: { code: 'error_docker_socket_denied', retry: 'permanent', progress: 'not_sent' },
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
  return { ...found, ...facts, provider: 'docker', operation: call.operation, target: call.target };
}

/**
 * Classifies a failed Docker answer by its status; anything unlisted is unexpected and permanent.
 * @param call The call that failed.
 * @param status The HTTP status.
 * @param cause The status and Docker's message.
 * @returns The provider error; every call only reads, so a temporary row stays temporary.
 */
export function dockerFailure(call: Call, status: number, cause: unknown): ProviderError {
  const row = statusRows.get(String(status));
  const vendorCode = String(status);
  if (row === undefined) {
    const found = problem(errors, 'error_docker_unexpected', { operation: call.operation, status });
    return provider(found, call, { retry: 'permanent', progress: 'bad_answer', vendorCode, cause });
  }
  const found = problem(errors, row.code, { operation: call.operation, socket: call.socket });
  return provider(found, call, { retry: row.retry, progress: row.progress, vendorCode, cause });
}

/**
 * Reads the system error code of a failed socket call, such as ENOENT.
 * @param thrown What the fetcher threw.
 * @returns The code, or undefined when it carries none.
 */
function codeOf(thrown: unknown): string | undefined {
  if (typeof thrown !== 'object' || thrown === null || !('code' in thrown)) return undefined;
  return typeof thrown.code === 'string' ? thrown.code : undefined;
}

/**
 * Builds the failure of a call that got no answer: a missing or closed socket, a timeout, or a broken read.
 * @param call The call.
 * @param thrown What the fetcher threw.
 * @returns The row of its socket error, or unavailable and temporary, since every call only reads.
 */
export function unanswered(call: Call, thrown: unknown): ProviderError {
  const vendorCode = codeOf(thrown);
  const row = vendorCode === undefined ? undefined : socketRows.get(vendorCode);
  const facts = row ?? {
    code: 'error_docker_unavailable',
    retry: 'temporary',
    progress: 'sent_without_answer',
  };
  const found = problem(errors, facts.code, { operation: call.operation, socket: call.socket });
  const { retry, progress } = facts;
  return provider(found, call, { retry, progress, vendorCode, cause: thrown });
}

/**
 * Builds the failure of an answer whose body cannot be read or has the wrong shape.
 * @param call The call.
 * @param cause Why the body was refused.
 * @returns A permanent bad answer.
 */
export function badAnswer(call: Call, cause: unknown): ProviderError {
  const found = problem(errors, 'error_docker_bad_answer', { operation: call.operation });
  return provider(found, call, {
    retry: 'permanent',
    progress: 'bad_answer',
    vendorCode: undefined,
    cause,
  });
}

/**
 * Builds the failure of a read Edgar refused to send.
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
