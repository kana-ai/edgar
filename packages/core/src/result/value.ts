/** The outcome of an operation that can fail in a way correct code expects. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/**
 * Wraps a value as a success.
 * @param value The value the operation produced.
 * @returns A successful result holding the value.
 */
export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

/**
 * Wraps an error as a failure.
 * @param error What went wrong.
 * @returns A failed result holding the error.
 */
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
