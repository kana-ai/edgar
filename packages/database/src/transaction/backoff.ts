/** The first retry waits up to this long. */
const backoffBaseMilliseconds = 25;

/** No retry waits longer than this. */
export const backoffCapMilliseconds = 1_000;

/** Waits before the next attempt. */
export type Pause = (attempt: number) => Promise<void>;

/**
 * Picks a full-jitter delay: random between zero and a cap that doubles per attempt.
 * @param attempt The attempt that just failed, from 1.
 * @param random A source of numbers in [0, 1).
 * @returns The delay in milliseconds.
 */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(
    backoffCapMilliseconds,
    backoffBaseMilliseconds * 2 ** Math.min(attempt - 1, 30),
  );
  return random() * ceiling;
}

/**
 * Sleeps for a full-jitter delay.
 * @param attempt The attempt that just failed, from 1.
 * @returns Once the delay passed.
 */
export async function jitteredPause(attempt: number): Promise<void> {
  await Bun.sleep(backoffDelay(attempt));
}
