import { err, ok, problem, type CallFailure, type Problem, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import {
  blockedQuestion,
  declinedText,
  fixRefusedText,
  stoppedText,
  uncheckedQuestion,
} from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { nextRound, parkQuestion, parkRecommendation, reviewLimits } from '../verdicts/review';
import {
  ParkOption,
  Reviewed,
  RetryOption,
  Slotted,
  type Triaged,
  type Reviewable,
  type Halt,
  type ParkAnswer,
  type RetryAnswer,
  type Proved,
  type Refused,
} from '../shared/state';
import { triagedOf } from './implement';
import { halted, moved } from './tracker';
import { carried, Reply, reread } from '../shared/reply';
import { advised, answerLabels, ask, heard, optionsOf } from './questions';

/** What the fixer answers: what it changed, or why it will not fix a finding. */
export const FixAnswer = z.union([
  z.strictObject({ changed: z.string() }),
  z.strictObject({ refusal: z.string().min(1).max(1000) }),
]);

/**
 * Decides after verify: an empty change goes back to the planner once, then ends declined; a check whose program is missing tells the card and ends the run, and checks that fail on the base commit too fail the run as temporary, since no code change can fix either; a verified change goes to review's stage settings, unless no check ran at all, neither the project's nor a CI's, which parks on a person before any branch, as the CI stage would refuse it after; a refusal goes back to the implementer, unless it makes no progress on the one before, or the run spent the attempts `max_attempts` allows; both park on a person.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The verified or refused state.
 * @returns A jump to review or implement, or the state the park waits with.
 */
export async function checked(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<
  Result<
    | z.infer<typeof Slotted>
    | Jump<
        'stage-review' | 'implement' | 'plan' | 'ended',
        | z.infer<typeof Reviewable>
        | z.infer<typeof Slotted>
        | z.infer<typeof Triaged>
        | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  if (!('refusal' in state)) {
    if (state.verify.verdict === 'passed' || state.project.ci !== 'none')
      return ok(new Jump('stage-review', state));
    const { proof: _proof, test: _test, verify: _verify, diff: _diff, ...slotted } = state;
    const options = optionsOf(RetryOption.options);
    const advice = advised(uncheckedQuestion, 'stop');
    return ok(await ask(ports, context, slotted, { waitStep: 'blocked', options, ...advice }));
  }
  const { refusal, outputs, verify: _verify, ...slotted } = state;
  if (refusal.code === 'error_change_empty') return ok(await emptied(ports, context, slotted));
  const unfixed = await unfixable(ports, context, slotted, refusal);
  if (unfixed !== undefined) return unfixed;
  const last = slotted.failures.at(-1);
  const next = { ...slotted, failures: [...slotted.failures, refusal] };
  const repeated = last !== undefined && stalled(last, refusal);
  const spent = next.failures.length >= ports.limits.maxAttempts;
  if (!repeated && !spent) return ok(new Jump('implement', next));
  const recommendation = repeated ? 'stop' : 'one_more_round';
  const asked = blockedQuestion(
    refusal.message,
    outputs,
    repeated ? undefined : next.failures.length,
    answerLabels[recommendation],
  );
  const options = optionsOf(RetryOption.options);
  return ok(
    await ask(ports, context, next, { waitStep: 'blocked', ...asked, options, recommendation }),
  );
}

/**
 * Follows an implementer that changed nothing: the plan goes back to the planner once with the implementer's notes as the reason, as a plan found wrong does; a second empty change ends the run declined with those notes, since the code takes no change.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The state without the refusal.
 * @returns The jump back to the planner, or the end of the run.
 */
async function emptied(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Slotted>,
): Promise<Jump<'plan', z.infer<typeof Triaged>> | Jump<'ended', z.infer<typeof Halt>>> {
  const reason = state.work.notes ?? errors.error_change_empty.description;
  if (state.replan === null) {
    const { plan, slot, asked, instructions } = state;
    const replan = { reason, previous: plan.summary, slot, asked, instructions };
    return new Jump('plan', { ...triagedOf(state), replan });
  }
  const found = problem(errors, 'error_flow_declined', { step: 'implement', reason });
  return halted(ports, context, state, declinedText('plan', reason), found);
}

/**
 * Ends the run on a refusal no change to the code fixes, without counting it against the change: a check whose program is missing tells the card and ends the run; checks that fail on the base commit too fail the run as temporary, so the card is told to retry it once the check environment is fixed.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The state without the refusal.
 * @param refusal The refusal.
 * @returns The end of the run, or undefined when a change may fix the refusal.
 */
async function unfixable(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Slotted>,
  refusal: z.infer<typeof Refused>['refusal'],
): Promise<Result<Jump<'ended', z.infer<typeof Halt>>, CallFailure> | undefined> {
  const { code, message } = refusal;
  if (code !== 'error_check_command_missing' && code !== 'error_checks_environment')
    return undefined;
  const { kind, fix } = errors[code];
  const found: Problem = { code, kind, message, fix };
  if (code === 'error_checks_environment')
    return err({ ...found, retry: 'temporary', progress: 'not_sent' });
  return ok(await halted(ports, context, state, `I stopped: ${message} ${fix}`, found));
}

/**
 * Tells whether a refusal makes no progress on the one before it: the same code with the same sentence, or for work left undone, a list that did not shrink.
 * @param last The refusal before.
 * @param refusal The new refusal.
 * @returns True when the implementer got no further.
 */
function stalled(
  last: z.infer<typeof Refused>['refusal'],
  refusal: z.infer<typeof Refused>['refusal'],
): boolean {
  if (last.code !== refusal.code) return false;
  if (last.undone === undefined || refusal.undone === undefined)
    return last.message === refusal.message;
  return refusal.undone >= last.undone;
}

/**
 * Decides after a review round with nextRound: blocking findings go on to the fixer, clean jumps to the evidence, which the verifier's stage follows, and a stuck loop owes its question and parks on a person.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The state for the fixer, or a jump to the evidence or the park.
 */
export async function decided(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<
  Result<z.infer<typeof Reviewed> | Jump<'collect' | 'park', z.infer<typeof Reviewed>>, CallFailure>
> {
  const { growthRatio, extraFiles } = state.project.knobs;
  const limits = {
    ...reviewLimits,
    maxGrowthRatio: growthRatio,
    maxExtraFiles: extraFiles,
    passes: ports.limits.reviewPasses,
  };
  const next = nextRound(state.rounds, limits, state.plan.paths);
  if (next.continue) return ok(state);
  if (next.stop.kind === 'clean') return ok(new Jump('collect', state));
  const { question } = parkQuestion(next.stop, state.rounds.at(-1)?.upheld ?? []);
  const advice = advised(question, parkRecommendation(next.stop, state.rounds));
  const options = optionsOf(ParkOption.options);
  return ok(
    new Jump('park', await ask(ports, context, state, { waitStep: 'park', options, ...advice })),
  );
}

/**
 * Reads the fixer's reply: a fixed change goes back to verify, which runs the checks again before the next review; a refusal ends the run with the fixer's reason on the card and asks nobody, since stopping is the only answer Edgar would recommend and a person could add no new fact.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The fixer's reply.
 * @returns A jump to verify with the proved state, the end of the run, the jump back to the fixer for a reply that does not match, or the failure.
 */
export async function fixed(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    Jump<
      'verify' | 'ended' | 'fix',
      z.infer<typeof Proved> | z.infer<typeof Reviewed> | z.infer<typeof Halt>
    >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'fix', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said) {
    const found = problem(errors, 'error_fix_refused', { reason: said.refusal });
    return ok(await halted(ports, context, state, fixRefusedText(said.refusal), found));
  }
  const { verify: _verify, ...proved } = state;
  return ok(new Jump('verify', proved));
}

/**
 * Follows a person's answer to a parked review loop: one more round goes back to the fixer, or to verify and a new review when the last review could not read the change; ship goes on to the branch, each with the person's instruction kept; stop tells the card and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns The state for the branch, a jump to the fixer or to the end, or the failure.
 */
export async function answered(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof ParkAnswer>,
): Promise<
  Result<
    | z.infer<typeof Reviewed>
    | Jump<
        'fix' | 'verify' | 'ended',
        z.infer<typeof Reviewed> | z.infer<typeof Proved> | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'park', Reviewed);
  if (!state.ok) return state;
  const { answer: choice, text } = answer;
  if (choice !== 'stop') await moved(ports, context, state.value, 'working');
  switch (choice) {
    case 'one_more_round': {
      if ((state.value.rounds.at(-1)?.unreviewed ?? null) === null)
        return ok(new Jump('fix', heard(state.value, text)));
      const { verify: _verify, ...proved } = heard(state.value, text);
      return ok(new Jump('verify', proved));
    }
    case 'ship':
      return ok(heard(state.value, text));
    case 'stop': {
      const found = problem(errors, 'error_flow_stopped', {
        step: 'the question after the review',
      });
      return ok(await halted(ports, context, state.value, stoppedText, found));
    }
    default:
      choice satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Follows a person's answer to a parked implementer: one more round goes back to the implementer with the person's instruction kept, stop tells the card and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns A jump to the implementer or to the end, or the failure.
 */
export async function unblocked(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof RetryAnswer>,
): Promise<
  Result<Jump<'implement' | 'ended', z.infer<typeof Slotted> | z.infer<typeof Halt>>, CallFailure>
> {
  const state = await carried(ports, context, 'blocked', Slotted);
  if (!state.ok) return state;
  if (answer.answer === 'one_more_round') {
    await moved(ports, context, state.value, 'working');
    return ok(new Jump('implement', heard(state.value, answer.text)));
  }
  const found = problem(errors, 'error_flow_stopped', {
    step: 'the question after the same problem came back',
  });
  return ok(await halted(ports, context, state.value, stoppedText, found));
}
