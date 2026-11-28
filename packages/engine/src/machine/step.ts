import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { deliveries, stepKinds, stepStatuses } from '@edgar/database';
import { errors } from '../error';

export { stepStatuses };

/** One step state. */
export type StepStatus = (typeof stepStatuses)[number];

/** The four step kinds. */
export type StepKind = (typeof stepKinds)[number];

/** How a remote step's unknown outcome is resolved after a crash. */
export type Delivery = (typeof deliveries)[number];

/** The states each step state may move to; a local step goes from pending to succeeded in one commit. */
export const stepMoves = {
  pending: ['running', 'waiting', 'succeeded', 'cancelled'],
  running: ['succeeded', 'failed', 'pending', 'unknown', 'cancelled'],
  waiting: ['succeeded', 'failed', 'cancelled'],
  unknown: ['succeeded', 'pending', 'running', 'failed', 'cancelled'],
  succeeded: [],
  failed: [],
  cancelled: [],
} as const satisfies Record<StepStatus, readonly StepStatus[]>;

/** The states a step in state `From` may move to. */
export type StepMoveTo<From extends StepStatus> = (typeof stepMoves)[From][number];

const moves: Readonly<Record<StepStatus, readonly StepStatus[]>> = stepMoves;

/**
 * Checks a step move read at runtime against the table.
 * @param from The step's current state.
 * @param to The state to move to.
 * @returns The new state, or error_engine_move_refused.
 */
export function moveStep(from: StepStatus, to: StepStatus): Result<StepStatus, Problem> {
  return moves[from].includes(to)
    ? ok(to)
    : err(problem(errors, 'error_engine_move_refused', { machine: 'step', from, to }));
}
