import type { Logger } from '@edgar/core';

/** The shares of an installation's hourly limit at which the meter says what used it, highest first. */
const marks: readonly number[] = [0.5, 0.2, 0.05, 0];

/** How many operations a quota line names. */
const named = 5;

/** The share of an installation's hourly limit kept for runs' steps: once no more than this is left, background calls, a feed's poll or a watch's check, are refused until the reset. */
export const reserveShare = 0.1;

/** One window of a rate limit as this worker saw it: when it resets, in seconds since the epoch, its limit, the fewest calls left any answer in it reported, its calls by operation, and the lowest mark it already logged. */
interface Window {
  readonly reset: number;
  readonly limit: number;
  remaining: number;
  readonly calls: Map<string, number>;
  logged: number;
}

/** Tells when a call to a rate limit's resource may be sent again, or undefined when it may be sent now. */
export type QuotaGate = (resource: string, background: boolean) => Date | undefined;

/** Counts one answered GitHub call by its operation, from the answer's rate-limit headers. */
export type QuotaMeter = (operation: string, headers: Headers) => void;

/** An installation's rate-limit windows by resource, which every meter and gate of its mounts share. */
export type QuotaWindows = Map<string, Window>;

/**
 * Reads the rate limit an answer reports, or nothing when it reports none whole.
 * @param headers The answer's headers.
 * @returns The resource, limit, remaining calls and reset, or undefined.
 */
function limitOf(headers: Headers):
  | {
      readonly resource: string;
      readonly limit: number;
      readonly remaining: number;
      readonly reset: number;
    }
  | undefined {
  const [limit, remaining, reset] = ['limit', 'remaining', 'reset'].map((name) => {
    const value = headers.get(`x-ratelimit-${name}`);
    return value === null || value.trim() === '' ? Number.NaN : Number(value);
  });
  if (limit === undefined || remaining === undefined || reset === undefined) return undefined;
  if (!(limit > 0) || !Number.isSafeInteger(remaining) || !Number.isSafeInteger(reset))
    return undefined;
  if (Number.isNaN(new Date(reset * 1000).getTime())) return undefined;
  return { resource: headers.get('x-ratelimit-resource') ?? 'core', limit, remaining, reset };
}

/**
 * Builds the meter of one installation's quota: it counts each answered call by operation in its rate limit's window, keeps the fewest calls left that the window's answers reported, and, when the share of the limit left falls past a mark not yet logged in that window, logs how much is left and the operations that used it most. An answer that reports an older window than the newest seen, such as one in flight across a reset, is not counted.
 * shortcut: each worker counts only its own calls, while the installation's quota is shared; the remaining count in the line is the installation's, the operations are this worker's. Count across workers in the database if that view proves too narrow.
 * @param log Where the lines go.
 * @param mount The mount whose installation it is.
 * @param windows The mount's windows, shared with its other meters.
 * @returns The meter.
 */
export function quotaMeter(log: Logger, mount: string, windows: QuotaWindows): QuotaMeter {
  return (operation, headers) => {
    const seen = limitOf(headers);
    if (seen === undefined) return;
    const { resource, limit, remaining, reset } = seen;
    const known = windows.get(resource);
    if (known !== undefined && reset < known.reset) return;
    const current: Window =
      known?.reset === reset
        ? known
        : { reset, limit, remaining, calls: new Map<string, number>(), logged: 1 };
    windows.set(resource, current);
    current.remaining = Math.min(current.remaining, remaining);
    current.calls.set(operation, (current.calls.get(operation) ?? 0) + 1);
    const lowest = Math.min(...marks.filter((each) => remaining / limit <= each));
    if (lowest >= current.logged) return;
    current.logged = lowest;
    const top = [...current.calls].sort((left, right) => right[1] - left[1]).slice(0, named);
    log.warn('github quota low', {
      mount,
      resource,
      remaining,
      limit,
      resetsAt: new Date(reset * 1000).toISOString(),
      calls: top.map(([name, times]) => `${name} x${times}`).join(', '),
    });
  };
}

/**
 * Builds the gate of one installation's quota over the windows its meters fill: while a window has not reset, a call is refused once nothing is left, and a background call once no more than the reserve is left, so runs' steps keep the reserve; a resource no answer reported yet is never refused.
 * @param windows The installation's windows.
 * @param now The clock, in milliseconds since the epoch.
 * @returns The gate.
 */
export function quotaGate(windows: QuotaWindows, now: () => number = Date.now): QuotaGate {
  return (resource, background) => {
    const window = windows.get(resource);
    if (window === undefined || window.reset * 1000 <= now()) return undefined;
    const floor = background ? Math.ceil(window.limit * reserveShare) : 0;
    return window.remaining <= floor ? new Date(window.reset * 1000) : undefined;
  };
}

/**
 * Names the rate limit's resource a REST call counts against, as GitHub's answers name it.
 * @param path The call's path.
 * @returns `graphql`, `code_search`, `search` or `core`.
 */
export function resourceOf(path: string): string {
  if (path === '/graphql') return 'graphql';
  if (path.startsWith('/search/code')) return 'code_search';
  return path.startsWith('/search/') ? 'search' : 'core';
}
