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
