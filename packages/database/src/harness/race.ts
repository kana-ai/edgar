import type { Result } from '@edgar/core';
import type { DatabaseFailure } from '../postgres/failure';
import type { Database, DatabaseTransaction } from '../postgres/pool';
import { transaction, type TransactionOptions } from '../transaction/execute';

/** One side of a race: a transaction body that calls `meet` when it is ready to race. */
export type Racer<T, E> = (
  transaction: DatabaseTransaction,
  meet: () => Promise<void>,
) => Promise<Result<T, E>>;

/**
 * Runs two transactions at once and holds each at its meeting point until both reached it; no sleeps. A racer that retries first waits for the other to finish, so the outcome does not depend on timing.
 * @param database The database, whose pool has at least two connections.
 * @param first The first body.
 * @param second The second body.
 * @param options The options both transactions run with; their pause runs before the wait.
 * @returns Both results, in order.
 */
export async function race<A, B, E, F>(
  database: Database,
  first: Racer<A, E>,
  second: Racer<B, F>,
  options: TransactionOptions = {},
): Promise<readonly [Result<A, E | DatabaseFailure>, Result<B, F | DatabaseFailure>]> {
  const latch = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const arrived = { count: 0 };
  const meet = async (): Promise<void> => {
    arrived.count += 1;
    if (arrived.count >= 2) latch.resolve();
    return latch.promise;
  };
  const pause = async (attempt: number): Promise<void> => {
    await options.pause?.(attempt);
    await finished.promise;
  };
  const racing = { ...options, pause };
  return Promise.all([
    transaction(database, (open) => first(open, meet).finally(latch.resolve), racing).finally(
      finished.resolve,
    ),
    transaction(database, (open) => second(open, meet).finally(latch.resolve), racing).finally(
      finished.resolve,
    ),
  ]);
}
