import { ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import {
  approvalQuestion,
  holdQuestion,
  ranOf,
  stoppedText,
  withEvidence,
  type Asking,
  cutAtWord,
} from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { touchedProtected } from './push';
import { HoldOption, Reviewed, Vetted, Vetting, type Halt, type HoldAnswer } from '../shared/state';
import { halted, moved } from './tracker';
import { carried, Reply, reread } from '../shared/reply';
import { advised, ask, heard, optionsOf } from './questions';

/** What the verifier must answer: a hold also names what a person reviewing the draft must check, as a question, and the answer it recommends, so a hold without them goes back to the verifier. */
export const VetReply = z.discriminatedUnion('verdict', [
  Vetting.omit({ leftOpen: true, unjudged: true }).extend({ verdict: z.literal('ship') }),
  Vetting.omit({ leftOpen: true, unjudged: true }).extend({
    verdict: z.literal('hold'),
    question: Vetting.shape.question.unwrap(),
    recommendation: HoldOption,
  }),
]);

/**
 * Reads the verifier's reply: ship and hold go on to the evidence and the branch with what no check proved, and a held change's pull request stays a draft that says why; a change to a protected path, or a project whose approvals ask a person before the branch or the pull request, owes one plain question with the answer Edgar recommends and parks on a person before any branch: a hold says the verifier's own question and recommendation, and the others recommend opening the pull request. A replay ends before any branch, as `cleared` decides.
 * shortcut: `push_branch` and `open_pr` share this one wait before the branch, so nothing reaches the forge unapproved; split them once a project needs the branch pushed before a person approves the pull request.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param reply The verifier's reply.
 * @returns The state for the hold wait, a jump to the evidence, the jump to the end for a replay, the jump back to the verifier for a reply that does not match, or the failure.
 */
export async function vetted(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Vetted>
    | Jump<'evidence' | 'vet' | 'ended', z.infer<typeof Vetted> | z.infer<typeof Reviewed>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'vet', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('vet', reply, VetReply, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: vetting, state } = read.value;
  return cleared(ports, context, { ...state, vetting });
}

/**
 * Decides what a vetted change needs before the branch, the one gate every way to the branch passes, with the verifier on or off: a replay ends here with the change, its findings and the verdict in its state, and nothing reaches the forge; otherwise it goes on to the evidence when it touches no protected path and the project asks no approval, also when the verifier held it, since its pull request then stays a draft for the person who merges it; otherwise it owes one plain question with the answer Edgar recommends and parks on a person.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param next The vetted state.
 * @returns The jump to the end for a replay, the jump to the evidence, the state for the hold wait, or the failure.
 */
export async function cleared(
  ports: CardPorts,
  context: LocalContext,
  next: z.infer<typeof Vetted> & { readonly vetting: z.infer<typeof VetReply> },
): Promise<
  Result<z.infer<typeof Vetted> | Jump<'evidence' | 'ended', z.infer<typeof Vetted>>, CallFailure>
> {
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value) return ok(new Jump('ended', next));
  const { vetting } = next;
  const touched = touchedProtected(next);
  const approval = next.project.approvals.length > 0;
  if (touched.length === 0 && !approval) return ok(new Jump('evidence', next));
  const reason =
    touched.length === 0
      ? vetting.riskReason
      : problem(errors, 'error_protected_path', { paths: touched.join(', ') }).message;
  const shown = (asking: Asking): Asking => withEvidence(asking, next.evidence);
  const advice =
    vetting.verdict === 'hold'
      ? advised(shown(holdQuestion(reason, vetting.question)), vetting.recommendation)
      : advised(
          shown(touched.length === 0 ? approvalQuestion(ranOf(next).text) : holdQuestion(reason)),
          'ship',
        );
  const options = optionsOf(HoldOption.options);
  return ok(
    await ask(ports, context, next, {
      waitStep: 'hold',
      options,
      ...advice,
      consented: 'stage-approval',
    }),
  );
}

/**
 * Follows a person's answer to a change that waited before the branch: ship goes on to the evidence and the branch, stop tells the card and ends the run. No answer, which the deploy that adopted a run held before this release leaves, goes on the same way, as a hold now does with no question, unless the change touches a protected path or the project asks an approval: then the run waits again on the question it already asked.
 * shortcut: the null answer is kept for runs waiting at the upgrade, remove once no unfinished run has one.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer, or null.
 * @returns The state for the branch, the jump back to the wait or to the end, or the failure.
 */
export async function released(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof HoldAnswer> | null,
): Promise<
  Result<
    z.infer<typeof Vetted> | Jump<'hold' | 'ended', z.infer<typeof Vetted> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'hold', Vetted);
  if (!state.ok) return state;
  const guarded =
    touchedProtected(state.value).length > 0 || state.value.project.approvals.length > 0;
  if (answer === null && guarded) return ok(new Jump('hold', state.value));
  if (answer?.answer !== 'stop') {
    await moved(ports, context, state.value, 'working', 'edgar');
    return ok(heard(state.value, answer?.text));
  }
  const found = problem(errors, 'error_flow_stopped', {
    step: 'the question about the unproven change',
  });
  return ok(await halted(ports, context, state.value, stoppedText, found));
}

/**
 * The verdict when the vet stage is off: ship, with the plan's risk and nothing listed as untested, as no verifier looked.
 * @param state The reviewed state.
 * @returns The verdict.
 */
export function unvetted(state: z.infer<typeof Reviewed>): z.infer<typeof VetReply> {
  const { risk, riskReason } = state.plan;
  return { untested: [], risk, riskReason, verdict: 'ship' };
}

/** How much a change held for what its review left open risks at the least. */
const leftRisks: Record<z.infer<typeof Vetting>['risk'], z.infer<typeof Vetting>['risk']> = {
  low: 'medium',
  medium: 'medium',
  high: 'high',
};

/**
 * Holds a verdict on a change pushed with findings the review still upholds, or with a review loop that stopped short of clean: each finding, with its path, or the stop, is left open, listed as untested and kept apart, so the pull request stays a draft that names them whatever a second look says, at a risk of at least medium; a review that left nothing open says so with an empty list, so a hold it once left can lift.
 * @param vetting The verifier's verdict, or the one with the vet stage off.
 * @param state The reviewed state, whose last round holds the findings.
 * @param stopped Why the review loop stopped short of clean, if it did.
 * @returns The verdict, held when anything is left open.
 */
export function heldOpen(
  vetting: z.infer<typeof Vetting>,
  state: z.infer<typeof Reviewed>,
  stopped: string | undefined,
): z.infer<typeof Vetting> {
  const upheld = state.rounds.at(-1)?.upheld ?? [];
  const placed = upheld.map((finding) => ({
    what: cutAtWord(`${finding.summary.replace(/[.!?]+$/, '')} (${finding.path})`, 300),
    why: 'My review still upholds this finding.',
    path: finding.path,
  }));
  const found = placed.map(({ path: _path, ...entry }) => entry);
  const stop =
    stopped === undefined || found.length > 0
      ? []
      : [{ what: cutAtWord(stopped, 300), why: 'My review stopped short of clean.' }];
  const leftOpen = [...placed, ...stop];
  if (leftOpen.length === 0) return { ...vetting, leftOpen };
  return {
    ...vetting,
    untested: [...found, ...vetting.untested].slice(0, 50),
    risk: leftRisks[vetting.risk],
    riskReason: stopped ?? 'My review still upholds findings in this change.',
    verdict: 'hold',
    question:
      vetting.question ?? 'Should a person check what my review left open before the merge?',
    recommendation: vetting.recommendation ?? 'stop',
    leftOpen,
  };
}
