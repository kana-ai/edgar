import { err, fromPromise, ok, type Result } from '@edgar/core';
import {
  cancelledFailure,
  exhaustedFailure,
  mapDatabaseFailure,
  type DatabaseFailure,
  type Stage,
} from '../postgres/failure';
import type { Database, DatabaseTransaction } from '../postgres/pool';
import { jitteredPause, type Pause } from './backoff';

/** How many times a serialization failure or a deadlock is tried before it is exhausted. */
export const transactionAttempts = 5;

const retriedStates: ReadonlySet<string> = new Set(['40001', '40P01']);

/** How one transaction runs. */
export interface TransactionOptions {
  readonly isolation?: 'read committed' | 'repeatable read' | 'serializable';
  readonly signal?: AbortSignal;
  readonly attempts?: number;
  readonly pause?: Pause;
}

class Rollback extends Error {
  constructor() {
    super('the transaction body returned an error');
  }
}

/**
 * Classifies a driver failure; a thrown value that did not come from the driver is a bug and is thrown on.
 * @param thrown What the driver threw.
 * @param stage Where it failed.
 * @returns The classified failure.
 */
function classify(thrown: unknown, stage: Stage): DatabaseFailure {
  const failure = mapDatabaseFailure(thrown, stage);
  if (failure === undefined)
    throw new Error(`database ${stage} failed with a value the driver did not throw`, {
      cause: thrown,
    });
  return failure;
}

/**
 * Runs the body once in a transaction; an error result rolls back through a private throw caught on the next line, and stays the answer even when the ROLLBACK itself fails, since nothing was committed.
 * @param database The typed database.
 * @param body The work.
 * @param isolation The isolation level, if not the default.
 * @returns The body's result, or the failure that ended the attempt.
 */
async function attempt<T, E>(
  database: Database,
  body: (transaction: DatabaseTransaction) => Promise<Result<T, E>>,
  isolation: TransactionOptions['isolation'],
): Promise<Result<Result<T, E>, DatabaseFailure>> {
  const state: { stage: Stage; refusal: Result<T, E> | undefined } = {
    stage: 'connect',
    refusal: undefined,
  };
  const builder =
    isolation === undefined
      ? database.transaction()
      : database.transaction().setIsolationLevel(isolation);
  const outcome = await fromPromise(
    () =>
      builder.execute(async (transaction) => {
        state.stage = 'statement';
        const result = await body(transaction);
        if (!result.ok) {
          state.refusal = result;
          throw new Rollback();
        }
        state.stage = 'commit';
        return result;
      }),
    (thrown) => thrown,
  );
  if (outcome.ok) return ok(outcome.value);
  if (state.refusal !== undefined) return ok(state.refusal);
  return err(classify(outcome.error, state.stage));
}

/**
 * Runs a body in one transaction: commits on ok, rolls back on an error, retries serialization failures and deadlocks with full-jitter backoff.
 * @param database The typed database.
 * @param body The work; it makes no network call and runs no query in parallel.
 * @param options Isolation, cancellation, attempts and the pause between them.
 * @returns The body's result, or the database failure that ended the transaction.
 */
export async function transaction<T, E>(
  database: Database,
  body: (transaction: DatabaseTransaction) => Promise<Result<T, E>>,
  options: TransactionOptions = {},
): Promise<Result<T, E | DatabaseFailure>> {
  const attempts = options.attempts ?? transactionAttempts;
  const pause = options.pause ?? jitteredPause;
  for (let count = 1; ; count += 1) {
    if (options.signal?.aborted === true) return err(cancelledFailure(options.signal.reason));
    const outcome = await attempt(database, body, options.isolation);
    if (outcome.ok) return outcome.value;
    if (!retriedStates.has(outcome.error.vendorCode ?? '')) return outcome;
    if (count >= attempts) return err(exhaustedFailure(outcome.error));
    await pause(count);
  }
}

/**
 * Runs reads outside a transaction and maps outages and timeouts to a failure.
 * @param database The typed database.
 * @param body The reads.
 * @returns The reads' value, or the database failure.
 */
export async function read<T>(
  database: Database,
  body: (database: Database) => Promise<T>,
): Promise<Result<T, DatabaseFailure>> {
  return fromPromise(
    () => body(database),
    (thrown) => classify(thrown, 'statement'),
  );
}
