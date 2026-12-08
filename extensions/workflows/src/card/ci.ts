import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { stale } from './collect';
import { settled } from './cycle';
import { ciFailingQuestion, ciStoppedAskedText, pullLink, sentence } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { Drafted, RetryOption, type Halt, type RetryAnswer } from '../shared/state';
import { halted, moved } from './tracker';
import { carried, Reply, reread } from '../shared/reply';
import { FixAnswer } from './loop';
import { ask, heard, optionsOf } from './questions';

/**
 * Sends a CI stage on after its cycles: undecided goes back to its last cycle, so a check gets every rerun `max_repairs` allows; a real failure goes on to the fixer, up to `max_repairs` fixes, then Edgar stops the repairs itself and says why on the card; a decided stage goes on to the verifier's second look, which leads to ready.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The drafted state after a cycle.
 * @returns The state for the fixer, or a jump to the last cycle, to the second look or to the park.
 */
export async function recycled(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Drafted>,
): Promise<
  Result<
    z.infer<typeof Drafted> | Jump<'ci-3' | 'retake' | 'ci-park', z.infer<typeof Drafted>>,
    CallFailure
  >
> {
  const { failing } = state.ci;
  if (failing === null) return ok(new Jump(settled(state.ci) ? 'retake' : 'ci-3', state));
  if (state.repairs < ports.limits.maxRepairs) return ok(state);
  const asked = ciFailingQuestion(failing.check, state.repairs);
  const options = optionsOf(RetryOption.options);
  return ok(
    new Jump(
      'ci-park',
      await ask(ports, context, state, {
        waitStep: 'ci-park',
        ...asked,
        options,
        decision: {
          optionId: 'stop',
          because: `The check ${failing.check} still fails after ${state.repairs} repairs, so another round has nothing new to try; the pull request names what I found under Open before merge.`,
        },
      }),
    ),
  );
}

/**
 * Reads the CI fixer's reply: a fix goes on to the checks and the push, counted against `max_repairs`; a refusal makes Edgar stop the repairs right away, with the fixer's reason on the card and under Open before merge.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param reply The fixer's reply.
 * @returns The state for the checks, a jump to the park, the jump back to the fixer for a reply that does not match, or the failure.
 */
export async function repaired(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<z.infer<typeof Drafted> | Jump<'ci-fix' | 'ci-park', z.infer<typeof Drafted>>, CallFailure>
> {
  const stored = await carried(ports, context, 'ci-fix', Drafted);
  if (!stored.ok) return stored;
  const read = reread('ci-fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said) {
    const check = state.ci.failing?.check ?? 'CI';
    const asked = ciFailingQuestion(check, state.repairs, said.refusal);
    const options = optionsOf(RetryOption.options);
    const parked = await ask(ports, context, state, {
      waitStep: 'ci-park',
      ...asked,
      options,
      decision: {
        optionId: 'stop',
        because: `I could not repair the check ${check}: ${sentence(said.refusal)} The pull request names what I found under Open before merge.`,
      },
    });
    return ok(new Jump('ci-park', parked));
  }
  return ok({ ...state, repairs: state.repairs + 1, ci: { ...state.ci, failing: null } });
}

/**
 * Follows a person's answer to a parked CI repair: one more round goes back to the fixer with the person's instruction kept; stop tells the card the pull request stays a draft and ends the run, after the evidence is taken again of a head the repairs pushed and written into the body, unless a revision handed over the push CI failed on: then the evidence is taken again of that push, the pull request is marked a draft with CI stopped, and the run goes back to the merge wait, so a later comment can still revise it.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns A jump to the fixer or to the end, or the failure.
 */
export async function unparked(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof RetryAnswer>,
): Promise<
  Result<
    Jump<'ci-fix' | 'retake' | 'ended', z.infer<typeof Drafted> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'ci-park', Drafted);
  if (!state.ok) return state;
  if (answer.answer === 'one_more_round') {
    await moved(ports, context, state.value, 'working', 'edgar');
    return ok(new Jump('ci-fix', heard(state.value, answer.text)));
  }
  const { ci } = state.value;
  const stopped: NonNullable<typeof ci.stopped> = {
    reason: 'real_failures',
    checks: [ci.failing?.check ?? 'CI'],
  };
  const drafted = { ...state.value, ci: { ...ci, failing: null, stopped } };
  if (state.value.handed !== undefined) return ok(new Jump('retake', drafted));
  if (ports.evidence.size > 0 && stale(state.value))
    return ok(new Jump('retake', { ...drafted, stopping: true }));
  return ok(await ciHalted(ports, context, state.value));
}

/**
 * Ends the run on a stopped CI repair: the card hears that the failing checks are open before merge.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @returns The jump to the end.
 */
export async function ciHalted(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Drafted>,
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  const found = problem(errors, 'error_flow_stopped', {
    question: 'the question about failing CI',
  });
  const link = pullLink(state.project.repository, state.pull);
  return halted(ports, context, state, ciStoppedAskedText(link), found);
}
