import { fromPromise } from '../result/capture';
import { err, ok, type Result } from '../result/value';

/** Why a fan-out stopped before every item succeeded. */
export type FanOutFailure<E> =
  | { readonly code: 'failed'; readonly first: E; readonly alsoFailed: number }
  | { readonly code: 'cancelled' }
  | { readonly code: 'timed_out' };

/** How wide a fan-out runs and when it gives up. */
export interface FanOutOptions {
  readonly limit: number;
  readonly signal: AbortSignal;
  readonly timeoutMilliseconds: number;
}

/** The work run for one item; it must stop when the signal aborts. */
export type FanOutWork<T, R, E> = (
  item: T,
  index: number,
  signal: AbortSignal,
) => Promise<Result<R, E>>;

interface Tally<T, R, E> {
  readonly entries: ArrayIterator<[number, T]>;
  readonly values: R[];
  readonly failures: E[];
  succeeded: number;
  thrown: { readonly cause: unknown } | undefined;
}

/**
 * Runs items through work with at most `limit` at once; the first failure aborts the siblings, every started task settles before it returns.
 * @param items The items, one task each.
 * @param options The limit (a whole number from 1 to 16), the caller's signal and the overall timeout.
 * @param work The task for one item.
 * @returns Every value in item order, or why it stopped.
 */
export function fanOut<T, R, E>(
  items: readonly T[],
  options: FanOutOptions,
  work: FanOutWork<T, R, E>,
): Promise<Result<readonly R[], FanOutFailure<E>>> {
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 16) {
    throw new Error(`fan-out limit ${options.limit} is not a whole number from 1 to 16`);
  }
  return run(items, options, work);
}

/**
 * Starts the slot workers under one joined signal and waits for all of them.
 * @param items The items, one task each.
 * @param options The checked limit, the caller's signal and the overall timeout.
 * @param work The task for one item.
 * @returns Every value in item order, or why it stopped.
 */
async function run<T, R, E>(
  items: readonly T[],
  options: FanOutOptions,
  work: FanOutWork<T, R, E>,
): Promise<Result<readonly R[], FanOutFailure<E>>> {
  const timeout = AbortSignal.timeout(options.timeoutMilliseconds);
  const local = new AbortController();
  const signal = AbortSignal.any([options.signal, timeout, local.signal]);
  const tally: Tally<T, R, E> = {
    entries: items.entries(),
    values: [],
    failures: [],
    succeeded: 0,
    thrown: undefined,
  };
  const slots = Math.min(options.limit, items.length);
  const workers = Array.from({ length: slots }, async () => {
    await drain(work, signal, local, tally);
  });
  await Promise.all(workers);
  if (tally.thrown !== undefined)
    throw new Error('a fan-out task threw', { cause: tally.thrown.cause });
  const stoppedFromOutside = signal.aborted && signal.reason !== local.signal.reason;
  if (stoppedFromOutside && tally.succeeded < items.length) {
    return err(
      options.signal.aborted && signal.reason === options.signal.reason
        ? { code: 'cancelled' }
        : { code: 'timed_out' },
    );
  }
  const [first, ...others] = tally.failures;
  if (first !== undefined) return err({ code: 'failed', first, alsoFailed: others.length });
  return ok(tally.values);
}

/**
 * One slot: takes the next item as soon as its last task settles, until the items run out or the signal aborts.
 * @param work The task for one item.
 * @param signal The joined signal every task receives.
 * @param local The controller a failure aborts.
 * @param tally The shared item iterator, values and failures.
 * @returns Nothing; results go into the tally.
 */
async function drain<T, R, E>(
  work: FanOutWork<T, R, E>,
  signal: AbortSignal,
  local: AbortController,
  tally: Tally<T, R, E>,
): Promise<void> {
  while (!signal.aborted) {
    const entry = tally.entries.next();
    if (entry.done === true) return;
    const [index, item] = entry.value;
    const settled = await fromPromise(
      () => work(item, index, signal),
      (cause: unknown) => ({ cause }),
    );
    if (!settled.ok) tally.thrown ??= settled.error;
    if (settled.ok && settled.value.ok) {
      tally.values[index] = settled.value.value;
      tally.succeeded += 1;
    }
    if (settled.ok && !settled.value.ok) tally.failures.push(settled.value.error);
    if (!settled.ok || !settled.value.ok) local.abort();
  }
}
