import type { JsonValue } from '@edgar/database';
import { clipUnits } from '../feeds/text';

/** The longest message or fix a stored failure keeps, so every stored failure still reads back. */
export const longestFailureText = 8_192;

/** The failure facts a run or step row records, as JSON, and when the vendor said the call may be sent again, which is never stored. */
export interface FailureFacts {
  readonly code?: string;
  readonly kind: string;
  readonly message?: string;
  readonly fix?: string;
  readonly retry?: string;
  readonly progress?: string;
  readonly retryAt?: Date | undefined;
}

/**
 * Turns failure facts into the JSON a `failure` column stores, with the fix a person reads when the failure has one, so a failure without one keeps the shape it always had; the message and the fix are cut to `longestFailureText`; never the cause, which can hold vendor text.
 * @param failure The problem or call failure.
 * @returns The stored JSON.
 */
export function failureJson(failure: FailureFacts): JsonValue {
  return {
    code: failure.code ?? null,
    kind: failure.kind,
    message: failure.message === undefined ? null : clipUnits(failure.message, longestFailureText),
    retry: failure.retry ?? null,
    progress: failure.progress ?? null,
    ...(failure.fix === undefined ? {} : { fix: clipUnits(failure.fix, longestFailureText) }),
  };
}
