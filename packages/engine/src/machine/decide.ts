import type { CallFailure, Result } from '@edgar/core';
import { backoffSeconds, longestVendorWaitSeconds, type RetryPolicy } from '../budget/budget';
import type { Delivery } from './step';

/** The abort reason a member's cancel carries; any other reason (shutdown, a lost lease, a timeout) writes no cancel. */
export const cancelReason = 'cancel';

/** The abort reason a stopping process gives the runs it holds, so their steps stop and the next process resumes them. */
export const shutdownReason = 'shutdown';

/** What a step records once its work returned: a member's cancel cancels the run and its step; any other abort of the run's signal, a shutdown or a lost lease, records nothing and leaves the step as it was for the next holder; an unaborted signal settles the step's own outcome, a call that ran out of time included. */
export type Interruption = 'cancel' | 'hand_back' | 'settle';

/**
 * Reads why the run's signal aborted, if it did.
 * @param signal The run's signal.
 * @returns cancel for a member's cancel, hand_back for a shutdown or a lost lease, settle when it did not abort.
 */
export function interruption(signal: AbortSignal): Interruption {
  if (!signal.aborted) return 'settle';
  return signal.reason === cancelReason ? 'cancel' : 'hand_back';
}

/**
 * Whether a signal was aborted by a member's cancel.
 * @param signal The run's signal.
 * @returns True only for an abort with the cancel reason.
 */
export function isCancelled(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason === cancelReason;
}

/** The step facts a decision needs. */
export interface StepSnapshot {
  readonly delivery: Delivery | null;
  readonly attempt: number;
  /** The outage requeues the step already had; they spend no attempt but lengthen the next outage's backoff. */
  readonly requeues: number;
  /** When the step's current unbroken outage was first requeued, since the step last made progress; null before its first. The step fails as exhausted once that is `outageWaitSeconds` ago. */
  readonly outageSince: Date | null;
  /** The rate limits the step already waited out; they spend no attempt, and the step waits out at most `rateLimitWaits`. */
  readonly rateLimited: number;
  readonly retry: RetryPolicy;
  readonly deadline: Date;
}

/** The time, the run's signal and a random source a decision may read. */
export interface DecideContext {
  readonly signal: AbortSignal;
  readonly now: Date;
  readonly random: () => number;
}

/** What the outcome commit does with a step after its call returned. */
export type Decision<Output> =
  | { readonly do: 'cancel' }
  | { readonly do: 'succeed'; readonly output: Output }
  | { readonly do: 'retry'; readonly afterSeconds: number }
  | { readonly do: 'requeue'; readonly afterSeconds: number; readonly failure: CallFailure }
  | { readonly do: 'lookup' }
  | { readonly do: 'fail'; readonly failure: CallFailure };

/**
 * Decides what to do after a call; the first matching rule wins and cancel is checked first.
 * @param step The step's delivery, attempts made, retry policy and run deadline.
 * @param outcome The call's value or failure.
 * @param context The run's signal, the current time and a random source.
 * @returns The decision for the outcome commit.
 */
export function decide<Output>(
  step: StepSnapshot,
  outcome: Result<Output, CallFailure>,
  context: DecideContext,
): Decision<Output> {
  if (isCancelled(context.signal)) return { do: 'cancel' };
  if (outcome.ok) return { do: 'succeed', output: outcome.value };
  const failure = outcome.error;
  const reached = failure.progress === 'sent_without_answer' || failure.progress === 'bad_answer';
  if (reached && step.delivery === 'lookup') return { do: 'lookup' };
  if (failure.retry !== 'temporary') return { do: 'fail', failure };
  if (movesDeadline(failure)) return waitOut(step, failure, context);
  if (failure.kind === 'unavailable') {
    const waited = backoffSeconds(step.attempt + step.requeues, step.retry, context.random);
    return requeue(step, failure, waited, context.now);
  }
  const afterSeconds = backoffSeconds(step.attempt, step.retry, context.random);
  const attemptsLeft = step.attempt < step.retry.attempts;
  if (attemptsLeft && (!reached || step.delivery === 'idempotent'))
    return { do: 'retry', afterSeconds };
  return { do: 'fail', failure: { ...failure, retry: attemptsLeft ? 'permanent' : 'exhausted' } };
}

/** How long one unbroken outage of a step is waited out, from its first requeue since the step last made progress, before the step fails as exhausted with it, so an outage that never passes, such as a local failure marked temporary, cannot keep a run waiting until its deadline. */
export const outageWaitSeconds = 7200;

/** The most rate limits one step waits out, each at most an hour, before it fails as exhausted. */
export const rateLimitWaits = 6;

/** The wait for a rate limit whose vendor named no reset. */
const unnamedResetSeconds = 300;

/** The most seconds added to a rate-limit wait at random, so runs limited together do not all wake at the reset. */
const spreadSeconds = 60;

/**
 * Tells whether a failure's wait moves the run deadline: a rate limit says when the call may be sent again, so waiting for it is not time the run spent working.
 * @param failure The failure.
 * @returns True for a rate limit.
 */
export function movesDeadline(failure: CallFailure): boolean {
  return failure.kind === 'rate_limited';
}

/**
 * Waits out a rate limit without spending an attempt: until the vendor's reset, at most an hour, or five minutes when it named none, plus a random spread; the deadline moves by the wait, so only the count of waits ends it.
 * @param step The step, for the waits it already had.
 * @param failure The rate limit.
 * @param context The time and the random source.
 * @returns A requeue, or a failure marked exhausted once the step waited out as many as it may.
 */
function waitOut<Output>(
  step: StepSnapshot,
  failure: CallFailure,
  context: DecideContext,
): Decision<Output> {
  if (step.rateLimited >= rateLimitWaits)
    return { do: 'fail', failure: { ...failure, retry: 'exhausted' } };
  const asked =
    failure.retryAt === undefined
      ? unnamedResetSeconds
      : Math.ceil((failure.retryAt.getTime() - context.now.getTime()) / 1000);
  const wait = Math.min(Math.max(asked, 0), longestVendorWaitSeconds);
  return {
    do: 'requeue',
    afterSeconds: wait + Math.ceil(context.random() * spreadSeconds),
    failure,
  };
}

/**
 * Requeues the run after an outage without spending an attempt, until the run's deadline or until the step's unbroken outage began `outageWaitSeconds` ago, whichever comes first; the requeue keeps the outage, so the journal says why the run waits.
 * @param step The step, for its run deadline and when its outage began.
 * @param failure The outage.
 * @param afterSeconds The backoff before the run is ready again.
 * @param now The current time.
 * @returns A requeue, or a failure marked exhausted when the outage lasted as long as it may or the backoff would pass the deadline.
 */
function requeue<Output>(
  step: StepSnapshot,
  failure: CallFailure,
  afterSeconds: number,
  now: Date,
): Decision<Output> {
  const waited = now.getTime() - (step.outageSince ?? now).getTime();
  return waited >= outageWaitSeconds * 1000 ||
    now.getTime() + afterSeconds * 1000 >= step.deadline.getTime()
    ? { do: 'fail', failure: { ...failure, retry: 'exhausted' } }
    : { do: 'requeue', afterSeconds, failure };
}
