import { err, ok, problem, type ExtensionState, type StateEntry } from '@edgar/core';
import { errors } from '../../src/error';

/** An in-memory state with versions, and what it holds. */
export interface MemoryState {
  readonly state: ExtensionState;
  readonly entries: Map<string, StateEntry>;
}

/**
 * Builds an in-memory state that checks versions like the host's.
 * @returns The state and its entries.
 */
export function memoryState(): MemoryState {
  const entries = new Map<string, StateEntry>();
  return {
    entries,
    state: {
      read: async (key) => ok(entries.get(key) ?? null),
      write: async (key, value, expectedVersion) => {
        const version = entries.get(key)?.version ?? null;
        if (version !== expectedVersion) {
          return err(problem(errors, 'error_slack_unavailable', { operation: 'state' }));
        }
        const next = (version ?? 0) + 1;
        entries.set(key, { value, version: next });
        return ok({ version: next });
      },
    },
  };
}
