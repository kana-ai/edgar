import type { JsonValue } from '@edgar/database';

/** The failure facts a run or step row records, as JSON. */
export interface FailureFacts {
  readonly code?: string;
  readonly kind: string;
  readonly message?: string;
  readonly retry?: string;
  readonly progress?: string;
}

/**
 * Turns failure facts into the JSON a `failure` column stores; never the cause, which can hold vendor text.
 * @param failure The problem or call failure.
 * @returns The stored JSON.
 */
export function failureJson(failure: FailureFacts): JsonValue {
  return {
    code: failure.code ?? null,
    kind: failure.kind,
    message: failure.message ?? null,
    retry: failure.retry ?? null,
    progress: failure.progress ?? null,
  };
}
