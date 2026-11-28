import type { Delivery, StepKind, StepStatus } from './step';

/** What a new holder does with the run's current step right after its claim. */
export type Recovery =
  | 'run'
  | 'rerun_same_key'
  | 'lookup'
  | 'resume_agent'
  | 'keep_waiting'
  | 'done';

/** The facts recovery reads from a step row. */
export interface RecoveryInput {
  readonly kind: StepKind;
  readonly status: StepStatus;
  readonly delivery: Delivery | null;
}

/**
 * Chooses how to resume a step after a crash, so every remote effect lands at most once.
 * @param step The step's kind, status and delivery.
 * @returns The recovery to perform; a local or wait step left running is a bug and throws.
 */
export function recover(step: RecoveryInput): Recovery {
  switch (step.status) {
    case 'succeeded':
    case 'failed':
    case 'cancelled':
      return 'done';
    case 'waiting':
      return 'keep_waiting';
    case 'pending':
      return 'run';
    case 'unknown':
      return step.kind === 'agent' ? 'resume_agent' : 'lookup';
    case 'running':
      if (step.kind === 'agent') return 'resume_agent';
      if (step.kind === 'remote')
        return step.delivery === 'idempotent' ? 'rerun_same_key' : 'lookup';
      throw new Error(`unreachable: a ${step.kind} step never stays running`);
    default:
      step.status satisfies never;
      throw new Error('unreachable');
  }
}
