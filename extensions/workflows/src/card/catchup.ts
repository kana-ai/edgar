import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { catchUpQuestion, catchUpStoppedText, prose, pullLink } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { Drafted, RetryOption, type Halt, type RetryAnswer } from '../shared/state';
import { halted } from './tracker';
import { carried, Reply, reread } from '../shared/reply';
import { ask, heard, optionsOf } from './questions';

/** What the merger answers: how it resolved the conflicts, or why a person must. */
const MergeAnswer = z.union([
  z.strictObject({ resolved: prose(2000) }),
  z.strictObject({ refusal: prose(1000) }),
]);

/** How many catch-ups of a run may fail before Edgar stops catching up and leaves the pull request open as it is. */
const catchUpTries = 2;

/**
 * Counts a failed catch-up: the first goes back to merge the base once more from the pull request's head; the second makes Edgar stop catching up itself and say why on the card, never closing the pull request.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The drafted state of the failed catch-up.
 * @param reason Why it failed.
 * @returns The jump back to the merge, or to the park.
 */
async function stuck(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Drafted>,
  reason: string,
): Promise<Jump<'catch-up-merge' | 'catch-up-park', z.infer<typeof Drafted>>> {
  const failures = state.catchUp.failures + 1;
  const catchUp = { ...state.catchUp, failures, merging: null, conflicts: [], failure: null };
  const next = { ...state, ci: { ...state.ci, failing: null }, catchUp };
  if (failures < catchUpTries) return new Jump('catch-up-merge', next);
  const link = pullLink(state.project.repository, state.pull);
  const asked = catchUpQuestion(link, state.project.defaultBranch, reason);
  const options = optionsOf(RetryOption.options);
  const parked = await ask(ports, context, next, {
    waitStep: 'catch-up-park',
    ...asked,
    options,
    decision: {
      optionId: 'stop',
      because: `Bringing the pull request up to date with ${state.project.defaultBranch} failed ${failures} times (${reason}), so another try would fail the same way; the pull request stays open as it is.`,
    },
  });
  return new Jump('catch-up-park', parked);
}

/**
 * Sends a pushed CI fix back to the first cycle, which reads the new head's checks; during a catch-up, a pushed merge commit does the same and ends the catch-up, and a merge whose checks failed, whose conflict markers remain or whose push the forge refused is a failed catch-up.
 * @param ports The ports.
 * @param context The step's context, whose transaction a question joins.
 * @param state The drafted state after the push.
 * @returns The jump to the first cycle, back to the merge, or to the park.
 */
export async function again(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Drafted>,
): Promise<
  Result<Jump<'ci-1' | 'catch-up-merge' | 'catch-up-park', z.infer<typeof Drafted>>, CallFailure>
> {
  const { catchUp, ci } = state;
  if (catchUp.merging === null) return ok(new Jump('ci-1', state));
  const checks =
    ci.failing === null ? null : `The checks failed after the merge: ${ci.failing.check}.`;
  const failure = catchUp.failure ?? checks;
  if (failure !== null) return ok(await stuck(ports, context, state, failure));
  return ok(new Jump('ci-1', { ...state, catchUp: { ...catchUp, merging: null, conflicts: [] } }));
}

/**
 * Reads the merge of the base into the pull request: a clean one needs no agent and goes on to the checks and the push; one with conflicts goes on to the merger.
 * @param state The drafted state after the merge.
 * @returns The state for the merger, or the jump to the checks.
 */
export function conflicted(
  state: z.infer<typeof Drafted>,
): Result<z.infer<typeof Drafted> | Jump<'ci-verify', z.infer<typeof Drafted>>, CallFailure> {
  return ok(state.catchUp.conflicts.length === 0 ? new Jump('ci-verify', state) : state);
}

/**
 * Reads the merger's reply: resolved conflicts go on to the checks and the push as a merge commit; a refusal is a failed catch-up.
 * @param ports The ports.
 * @param context The step's context, whose transaction a question joins.
 * @param reply The merger's reply.
 * @returns The jump to the checks, back to the merge or to the park, the jump back to the merger for a reply that does not match, or the failure.
 */
export async function resolved(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    Jump<'ci-verify' | 'catch-up' | 'catch-up-merge' | 'catch-up-park', z.infer<typeof Drafted>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'catch-up', Drafted);
  if (!stored.ok) return stored;
  const read = reread('catch-up', reply, MergeAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said) return ok(await stuck(ports, context, state, said.refusal));
  return ok(new Jump('ci-verify', state));
}

/**
 * Follows a person's answer to a parked catch-up: one more round merges the base again with the person's instruction kept; stop tells the card the pull request stays open and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns A jump back to the merge or to the end, or the failure.
 */
export async function unstuck(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof RetryAnswer>,
): Promise<
  Result<
    Jump<'catch-up-merge' | 'ended', z.infer<typeof Drafted> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'catch-up-park', Drafted);
  if (!state.ok) return state;
  if (answer.answer === 'one_more_round')
    return ok(new Jump('catch-up-merge', heard(state.value, answer.text)));
  const found = problem(errors, 'error_catch_up_stopped', { number: state.value.pull.number });
  const link = pullLink(state.value.project.repository, state.value.pull);
  return ok(await halted(ports, context, state.value, catchUpStoppedText(link), found));
}
