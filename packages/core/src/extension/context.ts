import { errors } from '../error';
import type { ProviderError } from '../errors/provider';
import type { LogSource } from '../logs/entry';
import { problem, type Problem } from '../result/problem';
import { err, type Result } from '../result/value';

/** One stored value of a mount's state, with the version a write must name to replace it. */
export interface StateEntry {
  readonly value: unknown;
  readonly version: number;
}

/** A mount's own key-value state; the host keys it by mount id, so a mount reaches only its own entries. */
export interface ExtensionState {
  readonly read: (key: string) => Promise<Result<StateEntry | null, Problem>>;
  readonly write: (
    key: string,
    value: unknown,
    expectedVersion: number | null,
  ) => Promise<Result<{ readonly version: number }, Problem>>;
}

/** A value a log line may carry; a `Secret` is not one, and its text is `[secret]` anyway. */
export type LogValue = string | number | boolean | null;

/** The named values of one log line. */
export type LogFields = Readonly<Record<string, LogValue>>;

/** Writes log lines for a mount; it takes only plain values, so it never prints a `Secret`. */
export interface Logger {
  readonly info: (message: string, fields?: LogFields) => void;
  readonly warn: (message: string, fields?: LogFields) => void;
  readonly error: (message: string, fields?: LogFields) => void;
}

/** The logger a mount gets when the host gives none: it drops every line. */
export const silentLogger: Logger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
});

/**
 * The state a mount gets when the host gives none: every read and write answers that there is no store.
 * @param mountId The mount, for the problem.
 * @returns A state that refuses every call.
 */
export function missingState(mountId: string): ExtensionState {
  const refused = async (): Promise<Result<never, Problem>> =>
    err(problem(errors, 'error_extension_state_unavailable', { mount: mountId }));
  return Object.freeze({ read: refused, write: refused });
}

/**
 * The failure source a mount gets when the host gives none: every read answers that this host keeps none for it.
 * @param mountId The mount, for the problem.
 * @returns A log source that refuses every read, permanently and before sending anything.
 */
export function missingFailures(mountId: string): LogSource {
  const refused: ProviderError = {
    ...problem(errors, 'error_extension_failures_unavailable', { mount: mountId }),
    retry: 'permanent',
    progress: 'not_sent',
    provider: 'edgar',
    operation: 'failures.read',
    vendorCode: undefined,
    target: mountId,
    cause: undefined,
  };
  return Object.freeze({ read: async () => err(refused) });
}
