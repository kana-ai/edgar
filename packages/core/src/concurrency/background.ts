/** The signals of calls made in the background, such as a feed's poll or a watch's check, rather than for a run's step. */
const marked = new WeakSet<AbortSignal>();

/**
 * Makes a signal that aborts when any given signal aborts and marks the calls it is given to as background work, so an extension may refuse them first when a shared quota runs low, and keep what is left for runs' steps.
 * @param signals The signals that stop the calls.
 * @returns The marked signal.
 */
export function inBackground(...signals: readonly AbortSignal[]): AbortSignal {
  const signal = AbortSignal.any([...signals]);
  marked.add(signal);
  return signal;
}

/**
 * Tells whether a call's signal marks it as background work.
 * @param signal The call's signal.
 * @returns True for a signal `inBackground` made.
 */
export function isBackground(signal: AbortSignal): boolean {
  return marked.has(signal);
}
