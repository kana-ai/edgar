/** Calls whose caller stopped waiting before they settled, by key, until they do. */
const unsettled = new Map<string, Promise<void>>();

/** What a keyed call returns once its signal aborts, what hears of an answer that came after, and whether it waits for an earlier call under its key to settle first. */
export interface KeyedOptions<T> {
  readonly outcome: T;
  readonly late: () => void;
  readonly afterEarlier: boolean;
}

/**
 * Resolves once a signal aborts.
 * @param signal The signal to watch.
 * @returns Undefined, once the signal has aborted.
 */
function abortedOf(signal: AbortSignal): Promise<undefined> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(undefined);
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
  });
}

/**
 * Makes a call, first waiting, when asked, until no earlier call under the same key is still running in this process, so a read-back and the send after it never race the call they follow. The signal bounds the wait and the call together. A call still running when the signal aborts stays under its key until it settles, and its answer is never returned: `late` hears of it.
 * @param key Names the effect the call makes, such as its idempotency key.
 * @param signal Ends the wait and the call.
 * @param run Starts the call; a rejection reaches the caller while it waits.
 * @param options The outcome once the signal aborts, what hears of a late answer, and whether to wait for an earlier call.
 * @returns The call's outcome, or the stopped outcome.
 */
export async function keyedCall<T>(
  key: string,
  signal: AbortSignal,
  run: () => Promise<T>,
  options: KeyedOptions<T>,
): Promise<T> {
  const aborted = abortedOf(signal);
  const earlier = options.afterEarlier ? unsettled.get(key) : undefined;
  if (earlier !== undefined) {
    const waited = await Promise.race([earlier.then(() => true), aborted]);
    if (waited === undefined) return options.outcome;
  }
  if (signal.aborted) return options.outcome;
  const call = run();
  const answered = await Promise.race([call.then((value) => ({ value })), aborted]);
  if (answered !== undefined) return answered.value;
  const settled: Promise<void> = call.then(options.late, options.late).then(() => {
    if (unsettled.get(key) === settled) unsettled.delete(key);
  });
  unsettled.set(key, settled);
  return options.outcome;
}
