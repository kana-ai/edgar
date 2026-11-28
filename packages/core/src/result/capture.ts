import { err, ok, type Result } from './value';

/**
 * Runs a call that may throw and turns the throw into a failed result; the one synchronous `catch`.
 * @param run The call that may throw.
 * @param mapThrown Turns what was thrown into the error.
 * @returns The value, or the mapped error.
 */
export function fromThrowing<T, E>(run: () => T, mapThrown: (thrown: unknown) => E): Result<T, E> {
  try {
    return ok(run());
  } catch (thrown) {
    return err(mapThrown(thrown));
  }
}

/**
 * Runs a call that may reject and turns the rejection into a failed result; the one asynchronous `catch`.
 * @param run The call that may reject.
 * @param mapThrown Turns what was thrown into the error.
 * @returns The value, or the mapped error.
 */
export async function fromPromise<T, E>(
  run: () => Promise<T>,
  mapThrown: (thrown: unknown) => E,
): Promise<Result<T, E>> {
  try {
    return ok(await run());
  } catch (thrown) {
    return err(mapThrown(thrown));
  }
}

/**
 * Describes a thrown value in one line.
 * @param thrown What was thrown.
 * @returns Its message.
 */
export function describeThrown(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}
