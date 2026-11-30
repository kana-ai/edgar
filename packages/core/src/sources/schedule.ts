import type { ProviderError } from '../errors/provider';
import type { Result } from '../result/value';

/** Work an extension wants done every few minutes, by one worker of the workspace at a time. */
export interface Schedule {
  /** Minutes between runs, an integer from 1 to 1440. */
  readonly everyMinutes: number;
  /** Runs the work once; a failure is a value, logged by its code, and the next run comes at the next due time. */
  readonly run: (signal: AbortSignal) => Promise<Result<void, ProviderError>>;
}
