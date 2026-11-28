import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { eventTypes, runStatuses } from '@edgar/database';
import { errors } from '../error';

export { eventTypes, runStatuses };

/** One run state. */
export type RunStatus = (typeof runStatuses)[number];

/** The states each run state may move to; finished states move nowhere. */
export const runMoves = {
  pending: ['claimed', 'cancelled', 'failed'],
  claimed: ['running', 'pending', 'cancelled', 'parked'],
  running: ['waiting', 'pending', 'succeeded', 'failed', 'cancelled', 'parked'],
  waiting: ['pending', 'failed', 'cancelled'],
  parked: ['pending', 'cancelled', 'failed'],
  succeeded: [],
  failed: [],
  cancelled: [],
} as const satisfies Record<RunStatus, readonly RunStatus[]>;

/** The states a run in state `From` may move to. */
export type RunMoveTo<From extends RunStatus> = (typeof runMoves)[From][number];

/** A run move the compiler checks: `to` must be a legal move from `from`, or absent to keep the state. */
export interface RunMove<From extends RunStatus> {
  readonly from: From;
  readonly to?: RunMoveTo<From>;
}

/** One journal event type. */
export type EventType = (typeof eventTypes)[number];

const moves: Readonly<Record<RunStatus, readonly RunStatus[]>> = runMoves;

/**
 * Checks a run move read at runtime against the table.
 * @param from The run's current state.
 * @param to The state to move to.
 * @returns The new state, or error_engine_move_refused.
 */
export function moveRun(from: RunStatus, to: RunStatus): Result<RunStatus, Problem> {
  return moves[from].includes(to)
    ? ok(to)
    : err(problem(errors, 'error_engine_move_refused', { machine: 'run', from, to }));
}
