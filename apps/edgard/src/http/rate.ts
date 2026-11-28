/** What the limiter answers: go ahead, or wait this many seconds. */
type Take = { readonly ok: true } | { readonly ok: false; readonly retryAfterSeconds: number };

/** Counts requests per key in fixed windows. */
export interface Limiter {
  readonly take: (key: string) => Take;
  readonly check: (key: string) => Take;
}

/**
 * Creates a fixed-window limiter.
 * shortcut: counts live in memory because one API process serves HTTP for a workspace; move them to the database if the API runs as several processes.
 * @param options How many requests a key may make per window, the window, and the clock.
 * @returns The limiter.
 */
export function createLimiter(options: {
  readonly limit: number;
  readonly windowMs: number;
  readonly now?: () => number;
}): Limiter {
  const now = options.now ?? Date.now;
  const windows = new Map<string, { start: number; count: number }>();
  const over = (window: { start: number; count: number } | undefined, at: number): Take =>
    window === undefined || at - window.start >= options.windowMs || window.count < options.limit
      ? { ok: true }
      : {
          ok: false,
          retryAfterSeconds: Math.ceil((window.start + options.windowMs - at) / 1000),
        };
  return {
    check: (key) => over(windows.get(key), now()),
    take: (key) => {
      const at = now();
      const window = windows.get(key);
      if (window === undefined || at - window.start >= options.windowMs) {
        if (windows.size > 10_000) {
          for (const [stale, open] of windows) {
            if (at - open.start >= options.windowMs) windows.delete(stale);
          }
        }
        windows.set(key, { start: at, count: 1 });
        return { ok: true };
      }
      const verdict = over(window, at);
      if (verdict.ok) window.count += 1;
      return verdict;
    },
  };
}
