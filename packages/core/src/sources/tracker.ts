import { createHash } from 'node:crypto';
import type { ProviderError } from '../errors/provider';
import type { Result } from '../result/value';
import type { UpstreamId } from './feeder';

/** What an owed write sets upstream: a comment, the status, the labels, the "seen" reaction, or the assignee, which only ever becomes Edgar's own account. */
export type Slot = `comment:${string}` | 'status' | 'labels' | 'reaction:seen' | 'assignee';

/** One owed write to deliver: its operation id, the card, the slot, the desired value frozen when it was queued, and for a comment slot that replies, the upstream comment it answers. */
export interface OwedWrite {
  readonly operationId: string;
  readonly target: UpstreamId;
  readonly slot: Slot;
  readonly desired: string;
  readonly queuedAt: Date;
  /** The upstream comment this comment replies to; only a comment slot carries one, and a tracker without threads may quote it instead. */
  readonly parentId?: string;
}

/** Writes back to a tracker once, and reads back a write whose answer was lost. */
export interface Tracker {
  readonly write: (
    write: OwedWrite,
    signal: AbortSignal,
  ) => Promise<Result<{ readonly remoteId: string }, ProviderError>>;
  /** Counts only markers on comments written by Edgar's own account, so nobody else can plant one ahead of a write. */
  readonly find: (
    write: OwedWrite,
    signal: AbortSignal,
  ) => Promise<Result<'present' | 'absent', ProviderError>>;
}

/**
 * Derives the operation id of an owed write from its row and version, never from model input.
 * @param row The owed write's row id.
 * @param version The version of the desired value.
 * @returns 32 hex characters, the same for the same row and version.
 */
export function operationId(row: string, version: number): string {
  return createHash('sha256').update(`${row}:${version}`).digest('hex').slice(0, 32);
}

/**
 * The hidden marker a comment carries so a lost answer can be read back.
 * @param operation The operation id.
 * @returns The marker text.
 */
export function marker(operation: string): string {
  return `<!-- edgar:op=${operation} -->`;
}
