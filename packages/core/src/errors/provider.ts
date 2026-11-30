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
