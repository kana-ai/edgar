import { err, microUsd, ok, problem, type MicroUsd, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

/** How often and how slowly a step's own temporary failures are retried. */
export interface RetryPolicy {
  readonly attempts: number;
  readonly baseSeconds: number;
  readonly capSeconds: number;
}

/** Three attempts, backing off from 1 s to at most 30 s. */
export const defaultRetryPolicy = {
  attempts: 3,
  baseSeconds: 1,
  capSeconds: 30,
} as const satisfies RetryPolicy;

/** How often and how slowly the outbox and owed writes retry a send: ten attempts, backing off from 5 s up to 10 minutes, about 20 minutes in all on average and at most 40, so a notice or a card write outlives a short outage of the service it goes to. A queued outbox row keeps the attempts it was stored with. */
export const deliveryRetryPolicy = {
  attempts: 10,
  baseSeconds: 5,
  capSeconds: 600,
} as const satisfies RetryPolicy;

/** The longest wait a vendor's reset sets on a retry or a rate-limit wait; a longer one is cut to this. */
export const longestVendorWaitSeconds = 3600;

/** Crashes and lost leases a run may spend before it parks; step failures never spend it. */
export const internalRetryBudget = 2;

/** A run's money cap, what it spent, and when it must be done. */
export interface Budget {
  readonly cap: MicroUsd;
  readonly spent: MicroUsd;
  readonly deadline: Date;
}

/**
 * Tells whether a run may start more paid work, and how much it may spend.
 * @param budget The run's cap, spend and deadline.
 * @param now The current time.
 * @returns The micro-dollars left, or error_run_deadline_passed or error_run_budget_spent.
 */
export function canStart(
  budget: Budget,
  now: Date,
): Result<{ readonly remaining: MicroUsd }, Problem> {
  if (now.getTime() >= budget.deadline.getTime()) {
    return err(
      problem(errors, 'error_run_deadline_passed', { deadline: budget.deadline.toISOString() }),
    );
  }
  if (budget.spent >= budget.cap) return err(problem(errors, 'error_run_budget_spent'));
  return ok({ remaining: microUsd.parse(budget.cap - budget.spent) });
}

/**
 * Chooses the wait before a retry with full jitter; the exponent is capped at 30, so it never overflows.
 * @param attempt The attempts made so far.
 * @param policy The base and cap seconds.
 * @param random A source of numbers from 0 up to 1.
 * @returns Seconds from 0 up to the smaller of the cap and base times 2 to the attempt.
 */
export function backoffSeconds(attempt: number, policy: RetryPolicy, random: () => number): number {
  return random() * Math.min(policy.capSeconds, policy.baseSeconds * 2 ** Math.min(attempt, 30));
}
