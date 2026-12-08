import { describe, expect, test } from 'bun:test';
import { err, ok, type CallFailure, type ErrorKind, type Progress, type Retry } from '@edgar/core';
import {
  cancelReason,
  decide,
  interruption,
  outageSeconds,
  outageTriesInRow,
  outageWaitSeconds,
  rateLimitWaits,
  shutdownReason,
  type StepSnapshot,
} from '../../src/machine/decide';

const now = new Date('2026-11-28T10:00:00.000Z');
const later = new Date('2026-11-29T10:00:00.000Z');
const open = { signal: new AbortController().signal, now, random: () => 0.5 };
const lookupStep: StepSnapshot = {
  delivery: 'lookup',
  attempt: 1,
  requeues: 0,
  rateLimited: 0,
  outageWaited: 0,
  outageSince: null,
  outageTries: null,
  retry: { attempts: 3, baseSeconds: 1, capSeconds: 30 },
  deadline: later,
};
const idempotentStep: StepSnapshot = { ...lookupStep, delivery: 'idempotent' };
const agentStep: StepSnapshot = { ...lookupStep, delivery: null };

/**
 * Builds a failed call.
 * @param kind The failure kind.
 * @param retry The retry state.
 * @param progress How far the call got.
 * @returns The failure.
 */
function failure(kind: ErrorKind, retry: Retry, progress: Progress): CallFailure {
  return { kind, retry, progress };
}

describe('decide', () => {
  test('does not cancel when the signal aborted for shutdown or a lost lease', () => {
    const stopped = { ...open, signal: AbortSignal.abort('lease_lost') };
    expect(decide(lookupStep, ok('done'), stopped)).toEqual({ do: 'succeed', output: 'done' });
  });

  test('cancels first when a cancel aborted the signal, whatever the call returned', () => {
    const aborted = { ...open, signal: AbortSignal.abort(cancelReason) };
    expect(decide(lookupStep, ok('done'), aborted)).toEqual({ do: 'cancel' });
    expect(
      decide(lookupStep, err(failure('unavailable', 'temporary', 'not_sent')), aborted),
    ).toEqual({ do: 'cancel' });
  });

  test('succeeds with the output of a good call', () => {
    expect(decide(lookupStep, ok({ id: 7 }), open)).toEqual({ do: 'succeed', output: { id: 7 } });
  });

  test.each(['sent_without_answer', 'bad_answer'] as const)(
    'looks up a lookup step whose call got as far as %s, even when permanent',
    (progress) => {
      const failed = failure('internal', 'permanent', progress);
      expect(decide(lookupStep, err(failed), open)).toEqual({ do: 'lookup', failure: failed });
    },
  );

  test("looks up a lookup step refused for a conflict on a later attempt, since an earlier attempt's late call may have landed the effect, and fails one on its first attempt", () => {
    const refused = failure('conflict', 'permanent', 'refused');
    expect(decide({ ...lookupStep, attempt: 2 }, err(refused), open)).toEqual({
      do: 'lookup',
      failure: refused,
    });
    expect(decide(lookupStep, err(refused), open)).toEqual({ do: 'fail', failure: refused });
    expect(decide({ ...idempotentStep, attempt: 2 }, err(refused), open)).toEqual({
      do: 'fail',
      failure: refused,
    });
  });

  test.each(['permanent', 'exhausted'] as const)('fails a %s failure as it came', (retry) => {
    const failed = failure('rejected', retry, 'refused');
    expect(decide(lookupStep, err(failed), open)).toEqual({ do: 'fail', failure: failed });
  });

  test('grows an outage backoff with the outage requeues its step already had, up to the cap', () => {
    const outage = failure('unavailable', 'temporary', 'not_sent');
    const requeued = { ...lookupStep, requeues: 3 };
    const long = { ...lookupStep, requeues: 20 };
    expect(decide(requeued, err(outage), open)).toMatchObject({ do: 'requeue', afterSeconds: 8 });
    expect(decide(long, err(outage), open)).toMatchObject({ do: 'requeue', afterSeconds: 15 });
  });

  test('requeues an outage without spending an attempt, and fails it once the backoff passes the deadline', () => {
    const outage = failure('unavailable', 'temporary', 'not_sent');
    expect(decide(lookupStep, err(outage), open)).toEqual({
      do: 'requeue',
      afterSeconds: 1,
      failure: outage,
    });
    const closeDeadline = { ...lookupStep, deadline: new Date(now.getTime() + 500) };
    expect(decide(closeDeadline, err(outage), open)).toEqual({
      do: 'fail',
      failure: { ...outage, retry: 'exhausted' },
    });
  });

  test('waits out an outage the step waited 45 minutes for, and fails one it waited two hours for as exhausted with it, though the deadline is far', () => {
    const outage = { ...failure('unavailable', 'temporary', 'not_sent'), code: 'error_git_failed' };
    const recent = { ...lookupStep, requeues: 200, outageWaited: 45 * 60 };
    expect(decide(recent, err(outage), open).do).toBe('requeue');
    const long = { ...lookupStep, requeues: 3, outageWaited: outageWaitSeconds };
    expect(decide(long, err(outage), open)).toEqual({
      do: 'fail',
      failure: { ...outage, retry: 'exhausted' },
    });
  });

  test('fails an outage that began longer ago than it may last as exhausted, however little the step waited', () => {
    const outage = failure('unavailable', 'temporary', 'not_sent');
    const began = (seconds: number) => new Date(now.getTime() - seconds * 1000);
    const recent = { ...lookupStep, outageSince: began(outageSeconds - 60) };
    expect(decide(recent, err(outage), open).do).toBe('requeue');
    const old = { ...lookupStep, outageSince: began(outageSeconds) };
    expect(decide(old, err(outage), open)).toEqual({
      do: 'fail',
      failure: { ...outage, retry: 'exhausted' },
    });
  });

  test('waits for a resource another run holds until the deadline, however long it waited already', () => {
    const busy: CallFailure = { ...failure('unavailable', 'temporary', 'not_sent'), queued: true };
    const waited = {
      ...lookupStep,
      outageWaited: 3 * outageWaitSeconds,
      outageSince: new Date(0),
      outageTries: 50,
    };
    expect(decide(waited, err(busy), open).do).toBe('requeue');
  });

  test('fails an agent step whose tries paid and ended in an outage as many times in a row as it may as exhausted, this one included', () => {
    const outage = failure('unavailable', 'temporary', 'not_sent');
    const before = { ...lookupStep, outageTries: outageTriesInRow - 1 };
    expect(decide(before, err(outage), open).do).toBe('requeue');
    expect(decide({ ...before, outageTries: outageTriesInRow }, err(outage), open)).toEqual({
      do: 'fail',
      failure: { ...outage, retry: 'exhausted' },
    });
    expect(decide({ ...lookupStep, outageTries: null }, err(outage), open).do).toBe('requeue');
  });

  test('waits out a rate limit until the vendor says it resets, spread by up to a minute, without spending an attempt', () => {
    const limited = {
      ...failure('rate_limited', 'temporary', 'refused'),
      retryAt: new Date(now.getTime() + 671_000),
    };
    expect(decide({ ...lookupStep, attempt: 3 }, err(limited), open)).toEqual({
      do: 'requeue',
      afterSeconds: 701,
      failure: limited,
    });
  });

  test('waits five minutes and the spread for a rate limit whose vendor named no reset, or a reset already past', () => {
    const unnamed = failure('rate_limited', 'temporary', 'refused');
    const past = { ...unnamed, retryAt: new Date(now.getTime() - 5_000) };
    expect(decide(lookupStep, err(unnamed), open)).toMatchObject({
      do: 'requeue',
      afterSeconds: 330,
    });
    expect(decide(lookupStep, err(past), open)).toMatchObject({ do: 'requeue', afterSeconds: 30 });
  });

  test('waits at most an hour for one rate limit, and past the run deadline, since the wait moves the deadline', () => {
    const far = {
      ...failure('rate_limited', 'temporary', 'refused'),
      retryAt: new Date(now.getTime() + 3 * 3_600_000),
    };
    const closeDeadline = { ...lookupStep, deadline: new Date(now.getTime() + 500) };
    expect(decide(closeDeadline, err(far), open)).toEqual({
      do: 'requeue',
      afterSeconds: 3_630,
      failure: far,
    });
  });

  test('fails a rate limit as exhausted once its step waited out as many as it may, whatever outages it had', () => {
    const limited = failure('rate_limited', 'temporary', 'refused');
    expect(
      decide({ ...lookupStep, rateLimited: rateLimitWaits - 1, requeues: 20 }, err(limited), open)
        .do,
    ).toBe('requeue');
    expect(decide({ ...lookupStep, rateLimited: rateLimitWaits }, err(limited), open)).toEqual({
      do: 'fail',
      failure: { ...limited, retry: 'exhausted' },
    });
  });

  test.each(['not_sent', 'refused'] as const)(
    'retries a temporary %s failure while attempts are left',
    (progress) => {
      expect(
        decide(
          { ...lookupStep, attempt: 2 },
          err(failure('conflict', 'temporary', progress)),
          open,
        ),
      ).toEqual({ do: 'retry', afterSeconds: 2 });
    },
  );

  test('retries a send to an idempotent step that got no answer', () => {
    expect(
      decide(idempotentStep, err(failure('conflict', 'temporary', 'sent_without_answer')), open),
    ).toEqual({ do: 'retry', afterSeconds: 1 });
  });

  test('fails exhausted at the last attempt where the attempt before retried', () => {
    const temporary = failure('conflict', 'temporary', 'not_sent');
    expect(decide({ ...lookupStep, attempt: 2 }, err(temporary), open).do).toBe('retry');
    expect(decide({ ...lookupStep, attempt: 3 }, err(temporary), open)).toEqual({
      do: 'fail',
      failure: { ...temporary, retry: 'exhausted' },
    });
  });

  test('never resends a call that may have landed on a target with no dedupe or lookup', () => {
    const maybeSent = failure('conflict', 'temporary', 'sent_without_answer');
    expect(decide(agentStep, err(maybeSent), open)).toEqual({
      do: 'fail',
      failure: { ...maybeSent, retry: 'permanent' },
    });
  });
});

describe('interruption', () => {
  test('a shutdown hands the step back with nothing recorded, unlike a member cancel', () => {
    expect(interruption(AbortSignal.abort(shutdownReason))).toBe('hand_back');
    expect(interruption(AbortSignal.abort(cancelReason))).toBe('cancel');
  });

  test('a lost lease hands the step back too, as another holder may own the run', () => {
    expect(interruption(AbortSignal.abort('lease_lost'))).toBe('hand_back');
  });

  test('a call that ran out of time settles its own outcome: the run signal did not abort, so decide requeues it', () => {
    const timedOut = failure('unavailable', 'temporary', 'sent_without_answer');
    expect(interruption(open.signal)).toBe('settle');
    expect(decide(idempotentStep, err(timedOut), open)).toEqual({
      do: 'requeue',
      afterSeconds: 1,
      failure: timedOut,
    });
  });
});
