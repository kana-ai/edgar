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
  /** The seconds the step waited out its current outage, since it last made progress or waited for a resource another run held; the step fails as exhausted once that reaches `outageWaitSeconds`. */
  readonly outageWaited: number;
  /** When the step's current outage was first requeued, since it last made progress or waited for a resource another run held, null before; the step fails as exhausted once that is `outageSeconds` ago, however little it waited. */
  readonly outageSince: Date | null;
  /** For an agent step, its tries in a row that paid for a model request and ended in an outage, this one included; the step fails as exhausted at `outageTriesInRow`. Null for any other step. */
  readonly outageTries: number | null;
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
  | { readonly do: 'lookup'; readonly failure?: CallFailure }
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
  if (reached && step.delivery === 'lookup') return { do: 'lookup', failure };
  if (refusedAgain(step, failure)) return { do: 'lookup', failure };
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

/**
 * Tells whether a lookup step's target refused a later attempt for good as a conflict: the effect may be there already, landed by an earlier attempt's call that a cut left running, so the lookup decides; a first attempt has no earlier call, and a temporary conflict is retried as it is.
 * @param step The step.
 * @param failure The call's failure.
 * @returns True when the lookup decides.
 */
function refusedAgain(step: StepSnapshot, failure: CallFailure): boolean {
  if (step.delivery !== 'lookup' || step.attempt <= 1) return false;
  return (
    failure.kind === 'conflict' && failure.progress === 'refused' && failure.retry !== 'temporary'
  );
}

/** How long a step waits out one outage, counted in the waits since it last made progress and not in the time its tries ran, before it fails as exhausted with it, so an outage that never passes, such as a local failure marked temporary, cannot keep a run waiting until its deadline. */
export const outageWaitSeconds = 7200;

/** How long a step's outage may last since its first requeue after the step last made progress, however little it waited, such as calls that hang for long before they fail, before the step fails as exhausted with it. */
export const outageSeconds = 8 * 3600;

/** The most tries in a row of an agent step that may pay for a model request and then end in an outage before it fails as exhausted; a try that paid nothing counts only in the waits. */
export const outageTriesInRow = 6;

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
 * Tells whether a step waited out an outage as long as it may: `outageWaitSeconds` of waits, `outageSeconds` since its first requeue, or for an agent step `outageTriesInRow` paid tries in a row; a wait for a resource another run holds is never cut short.
 * @param step The step, for its waits, when its outage began and its tries.
 * @param failure The outage.
 * @param now The current time.
 * @returns True once the step may wait no more.
 */
function outageSpent(step: StepSnapshot, failure: CallFailure, now: Date): boolean {
  if (failure.queued === true) return false;
  const lasted = now.getTime() - (step.outageSince ?? now).getTime();
  return (
    step.outageWaited >= outageWaitSeconds ||
    lasted >= outageSeconds * 1000 ||
    (step.outageTries ?? 0) >= outageTriesInRow
  );
}

/**
 * Requeues the run after an outage without spending an attempt, until the run's deadline or until the step waited out the outage as long as `outageSpent` allows, whichever comes first; the requeue keeps the outage, so the journal says why the run waits.
 * @param step The step, for its run deadline, its waits and its tries.
 * @param failure The outage.
 * @param afterSeconds The backoff before the run is ready again.
 * @param now The current time.
 * @returns A requeue, or a failure marked exhausted when the step waited as long as it may or the backoff would pass the deadline.
 */
function requeue<Output>(
  step: StepSnapshot,
  failure: CallFailure,
  afterSeconds: number,
  now: Date,
): Decision<Output> {
  return outageSpent(step, failure, now) ||
    now.getTime() + afterSeconds * 1000 >= step.deadline.getTime()
    ? { do: 'fail', failure: { ...failure, retry: 'exhausted' } }
    : { do: 'requeue', afterSeconds, failure };
}
