import type { ErrorKind, Problem } from '../result/problem';

/** Whether retrying this one operation can help; a mapping row must opt in to `temporary`. */
export type Retry = 'permanent' | 'temporary' | 'exhausted';

/** How far a request got before it failed. */
export type Progress = 'not_sent' | 'sent_without_answer' | 'bad_answer' | 'refused';

/** The facts the engine decides on after a failed call; a provider error and a database failure both carry them. */
export interface CallFailure {
  readonly kind: ErrorKind;
  readonly retry: Retry;
  readonly progress: Progress;
  /** When the vendor said this call may be sent again, when it said. */
  readonly retryAt?: Date | undefined;
  /** Set on a temporary failure that waits for a resource another run holds, such as the only slot of a pool, which is not an outage: only the run's deadline bounds the wait. */
  readonly queued?: true;
}

/** A classified failure of one outside call: the problem a person reads, the facts code branches on, and the original. */
export interface ProviderError extends Problem, CallFailure {
  readonly provider: string;
  readonly operation: string;
  readonly vendorCode: string | undefined;
  readonly target: string | undefined;
  readonly cause: unknown;
}

/** One row of a vendor's mapping table, from a status or vendor code to a catalog code and its facts. */
export interface MappingRow<Code extends `error_${string}`> {
  readonly code: Code;
  readonly retry: Retry;
  readonly progress: Progress;
}

/**
 * Reads when a vendor said a call may be sent again from its Retry-After header: whole seconds or an HTTP date.
 * @param headers The answer's headers.
 * @param now The time now, in milliseconds since the epoch.
 * @returns The time, or undefined when the header is absent or unreadable.
 */
export function retryAtOf(headers: Headers, now: number): Date | undefined {
  const text = headers.get('retry-after')?.trim() ?? '';
  if (/^\d+$/.test(text)) return new Date(now + Number(text) * 1000);
  const at = text.endsWith('GMT') ? Date.parse(text) : Number.NaN;
  return Number.isNaN(at) ? undefined : new Date(at);
}

/** The call a provider error names: its operation and its target. */
type CallSite = Pick<ProviderError, 'operation' | 'target'>;

/** What a vendor mapping found about a failed call. */
type CallFacts = Pick<ProviderError, 'retry' | 'progress' | 'vendorCode' | 'cause' | 'retryAt'>;

/**
 * Builds a provider error from a problem, the call it stopped and the facts a vendor mapping found.
 * @param provider The provider the call went to, such as github.
 * @param found The problem a person reads.
 * @param call The call that failed; only its operation and target are kept.
 * @param facts The retry state, how far the request got, the vendor code, the original and, when the vendor said, when to retry.
 * @returns The provider error.
 */
export function providerError(
  provider: string,
  found: Problem,
  call: CallSite,
  facts: CallFacts,
): ProviderError {
  return { ...found, ...facts, provider, operation: call.operation, target: call.target };
}

/**
 * Builds the failure of a call that was never sent, from a problem the extension found itself.
 * @param provider The provider the call would have gone to.
 * @param found The problem that stopped it.
 * @param call The call.
 * @param cause The detail, if any.
 * @returns A permanent, unsent failure.
 */
export function notSentError(
  provider: string,
  found: Problem,
  call: CallSite,
  cause?: unknown,
): ProviderError {
  return providerError(provider, found, call, {
    retry: 'permanent',
    progress: 'not_sent',
    vendorCode: undefined,
    cause,
  });
}

/**
 * Builds the failure of an answer whose body cannot be read or has the wrong shape.
 * @param provider The provider that answered.
 * @param found The extension's bad answer problem.
 * @param call The call.
 * @param cause Why the body was refused.
 * @returns A permanent bad answer.
 */
export function badAnswerError(
  provider: string,
  found: Problem,
  call: CallSite,
  cause: unknown,
): ProviderError {
  return providerError(provider, found, call, {
    retry: 'permanent',
    progress: 'bad_answer',
    vendorCode: undefined,
    cause,
  });
}

/** The extension's own answers to a call that got none: its problems and whether no answer may be retried. */
interface Unanswered {
  readonly refused: Problem;
  readonly unavailable: Problem;
  readonly retry: Retry;
}

/**
 * Builds the failure of a call that got no answer: the host's refusal to send it, or a network error or a timeout.
 * @param provider The provider the call went to.
 * @param call The call.
 * @param cause What the fetcher threw.
 * @param found The problem of a refused fetch, the problem of no answer, and the retry state of no answer: temporary only when the call is safe to repeat.
 * @returns The refusal, permanent and never sent, when the host refused the fetch; otherwise unavailable, maybe sent.
 */
export function unansweredError(
  provider: string,
  call: CallSite,
  cause: unknown,
  found: Unanswered,
): ProviderError {
  if (cause instanceof Error && '_tag' in cause && cause._tag === 'fetch_refused')
    return notSentError(provider, found.refused, call, cause);
  return providerError(provider, found.unavailable, call, {
    retry: found.retry,
    progress: 'sent_without_answer',
    vendorCode: undefined,
    cause,
  });
}
