/** An expected failure is a value: the caller branches on `ok`. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Data a screen waits for: still loading, or loaded with its result. */
export type Remote<T, E> =
  | { readonly state: 'loading' }
  | { readonly state: 'loaded'; readonly result: Result<T, E> };
