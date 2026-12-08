import { err, ok, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import {
  blockedText,
  cutAtWord,
  declinedText,
  landedText,
  prose,
  refusedText,
  outsideText,
  sentence,
  stoppedText,
} from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import {
  blocking,
  nextRound,
  outsideFindings,
  parkReason,
  personFindings,
  reviewLimits,
  reviewsFixOnly,
  drives,
  settled,
} from '../verdicts/review';
import {
  Reviewed,
  Slotted,
  type Triaged,
  type Planned,
  Reviewable,
  type Halt,
  type ParkAnswer,
  type RetryAnswer,
  type Proved,
  Refused,
  roundChangedLimit,
  FixLine,
  maxReplans,
  reaskReplyLimit,
  upheldLimit,
} from '../shared/state';
import { offBaseCode, replanOf, reslotOf } from './implement';
import { planPathLimit, repositoryPath } from './plan';
import { halted, moved } from './tracker';
import { carried, Reply, reread } from '../shared/reply';
import { heard } from './questions';

/** A finding the fixer left unfixed, by its id, with the cause it gives and why, read leniently: unknown keys are dropped, a long reason is cut at a word, and a cause that is not text reads as none; only `budget` and `design` are causes Edgar takes, and any other is a refusal. */
const LeftEntry = z.object({
  id: z.string().min(1).max(100),
  cause: z.string().max(100).catch(''),
  reason: z.string().transform((text) => cutAtWord(text.trim(), 300)),
});

/** The findings the fixer left, keeping each entry that reads and dropping one that does not, so a model's reply never stops a run on its shape alone. */
const LeftList = z
  .array(z.unknown())
  .catch([])
  .transform((entries) =>
    entries.flatMap((entry) => {
      const read = LeftEntry.safeParse(entry);
      return read.success ? [read.data] : [];
    }),
  )
  .pipe(z.array(LeftEntry).max(upheldLimit).catch([]));

/** The causes for which a fixer may leave a finding: it does not fit what the change may still grow by, or it needs a change to the approved design. */
const leftCauses: ReadonlySet<string> = new Set(['budget', 'design']);

/** What the fixer answers: what it changed, with a line for the commit for each finding it fixed, which an answer from before those lines leaves out, and a list that does not fit reads as none, never failing the reply, with the findings it left, which an answer from before them leaves out, or why it will not fix a finding. */
export const FixAnswer = z.union([
  z.strictObject({
    changed: z.string(),
    fixes: z.array(FixLine).max(upheldLimit).catch([]),
    left: LeftList.optional(),
  }),
  z.strictObject({ refusal: prose(1000) }),
]);

/**
 * Decides after verify: a checkout that did not hold its base commit goes back to a fresh checkout of the base, keeping the plan; an empty change goes back to the planner, and ends declined once the run planned again as often as it may; a check whose program is missing tells the card and ends the run, and checks that fail on the base commit too fail the run as temporary, since no code change can fix either; a verified change no review round recorded yet goes first to the check for another change that already makes it, and any verified change then to review's stage settings, also when no check ran at all, neither the project's nor a CI's, since its pull request then names that as open before merge; a change that asks for a dependency version no registry has goes back to the implementer once with the facts, and a second such refusal in a row ends the run declined with them; any other refusal goes back to the implementer, unless it makes no progress on the one before, or the run spent the attempts `max_attempts` allows, which sends the plan back to the planner with the refusal, and ends the run declined with the refusal on the card once the run planned again as often as it may; nobody is asked.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The verified or refused state.
 * @returns A jump to review, implement, the planner or the end.
 */
export async function checked(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<
  Result<
    Jump<
      'early-landed' | 'stage-review' | 'implement' | 'plan' | 'ended' | 'slot',
      | z.infer<typeof Reviewable>
      | z.infer<typeof Planned>
      | z.infer<typeof Slotted>
      | z.infer<typeof Triaged>
      | z.infer<typeof Halt>
    >,
    CallFailure
  >
> {
  if (!('refusal' in state))
    return ok(new Jump(state.rounds.length === 0 ? 'early-landed' : 'stage-review', state));
  const { refusal, outputs, verify: _verify, ...slotted } = state;
  if (refusal.code === offBaseCode) return ok(reslotOf(slotted));
  if (refusal.code === 'error_change_empty') return ok(await emptied(ports, context, slotted));
  const unfixed = await unfixable(ports, context, slotted, refusal);
  if (unfixed !== undefined) return unfixed;
  const last = slotted.failures.at(-1);
  if (refusal.code === unresolvedCode && last?.code === unresolvedCode)
    return ok(await unresolvedOut(ports, context, slotted, refusal));
  const next = { ...slotted, failures: [...slotted.failures, refusal] };
  const repeated = last !== undefined && stalled(last, refusal);
  const spent = next.failures.length >= ports.limits.maxAttempts;
  if (!repeated && !spent) return ok(new Jump('implement', next));
  return ok(await refusedOut(ports, context, next, { refusal, outputs }, repeated));
}

/** The refusal of a change that asks for a dependency version no registry has, which goes back to the implementer once with the facts. */
const unresolvedCode = 'error_dependency_unresolved';

/**
 * Ends the run declined when the change asked for a dependency version no registry has a second time in a row, with the packages, what they ask and the newest real releases on the card, so no pull request opens on a version that does not exist and no plan is paid for again on a release that is not out.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The state without the refusal.
 * @param refusal The refusal, which names each requirement.
 * @returns The end of the run.
 */
async function unresolvedOut(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Slotted>,
  refusal: z.infer<typeof Refused>['refusal'],
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  const found = problem(errors, 'error_flow_declined', { reason: refusal.message });
  return halted(ports, context, state, declinedText('plan', refusal.message), found);
}

/** How much of each failed check's output the planner reads when the implementer's refusals ran out, in characters. */
const replanTail = 1500;

/**
 * Follows the implementer's refusals once they ran out: the plan goes back to the planner, in the same checkout, with the last refusal and the end of each failed check's output, since another attempt at the same plan would only repeat it; once the run planned again as often as it may, the run ends declined with the refusal on the card.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The state with the refusals.
 * @param last The last refusal, with the end of each failed check's output.
 * @param repeated Whether the last refusal repeated the one before, rather than the attempts running out.
 * @returns The jump back to the planner, or the end of the run.
 */
async function refusedOut(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Slotted>,
  last: Pick<z.infer<typeof Refused>, 'refusal' | 'outputs'>,
  repeated: boolean,
): Promise<Jump<'plan', z.infer<typeof Triaged>> | Jump<'ended', z.infer<typeof Halt>>> {
  const { refusal, outputs } = last;
  const tails = outputs.map(
    (output) => `The last lines of ${output.check}:\n${output.tail.slice(-replanTail)}`,
  );
  const learned = [`My attempts ran out on this refusal: ${refusal.message}`, ...tails];
  const again = replanOf(state, learned.join('\n\n'));
  if (again !== undefined) return new Jump('plan', again);
  const text = refusedText(refusal.message, outputs, repeated ? undefined : state.failures.length);
  const found = problem(errors, 'error_flow_declined', { reason: refusal.message });
  return halted(ports, context, state, text, found);
}

/**
 * Follows an implementer that changed nothing: after a fresh checkout of a base where a pull request the run waited for merged, the run ends declined as covered, already merged there; otherwise the plan goes back to the planner with the implementer's notes as the reason, as a plan found wrong does; an empty change once the run planned again as often as it may ends the run declined with those notes, since the code takes no change, and moves the card to done.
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
  const { rebased } = state;
  if (rebased !== undefined) {
    const found = problem(errors, 'error_change_covered', {
      title: rebased.title,
      pull: rebased.url,
    });
    return halted(ports, context, state, landedText(rebased), found, undefined, 'testing');
  }
  const reason = state.work.notes ?? errors.error_change_empty.description;
  const again = replanOf(state, reason);
  if (again !== undefined) return new Jump('plan', again);
  const found = problem(errors, 'error_flow_declined', { reason });
  return halted(ports, context, state, declinedText('plan', reason), found, undefined, 'done');
}

/**
 * Fails the run on a refusal no change to the code fixes, without counting it against the change: checks that fail on the base commit too fail the run as temporary, so the card is told to retry it once the check environment is fixed. A check whose program the host lacks is no refusal; verify counts it as unproved.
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
  if (code !== 'error_checks_environment') return undefined;
  const { kind, fix } = errors[code];
  return err({ code, kind, message, fix, retry: 'temporary', progress: 'not_sent' });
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
 * Adds the files the change touched beyond the plan to the plan's paths, so later rounds, the verifier and the pull request see the change as it is; up to `review_extra_files` new files outside the plan in one round are added this way, more is a growth stop that nextRound finds first, and a protected path still waits for a person before the branch.
 * @param state The reviewed state.
 * @returns The state, with the wider plan when the last round touched files beyond it.
 */
function widened(state: z.infer<typeof Reviewed>): z.infer<typeof Reviewed> {
  const { paths } = state.plan;
  const touched = state.rounds.at(-1)?.changedPaths ?? [];
  const added = touched.filter(
    (path) => !paths.includes(path) && repositoryPath.safeParse(path).success,
  );
  if (added.length === 0) return state;
  const wider = [...paths, ...added].slice(0, planPathLimit);
  return { ...state, plan: { ...state.plan, paths: wider } };
}

/**
 * Says what the review loop learned for the planner that plans again: why it stopped, every finding the last round sent to the fixer, which the new plan must cover, never one left for later, the checks only a person can run, which it must not build work around, and the files the work in the checkout already changes.
 * @param state The reviewed state.
 * @param reason Why the loop stopped.
 * @returns What the planner reads as the reason the last plan went wrong.
 */
function learnedFrom(state: z.infer<typeof Reviewed>, reason: string): string {
  const last = state.rounds.at(-1);
  const sent = settled(state.rounds, state.rounds.length - 1).fix;
  const upheld = sent.map((finding) => `- ${finding.path}: ${finding.summary}`);
  const findings =
    upheld.length === 0
      ? []
      : [
          `The review upheld these findings. The new plan must cover every finding, with every file it needs in paths:\n${upheld.join('\n')}`,
        ];
  const work =
    last === undefined
      ? []
      : [
          `The work so far changes ${last.changedPaths.join(', ') || 'no file'} (${last.diffLines} changed lines), and it stays in the checkout for the next implementer.`,
        ];
  const checks = personFindings(state).map(
    (finding) => `- ${finding.summary.replace(/[.!?]+$/, '')} (${finding.path})`,
  );
  const person =
    checks.length === 0
      ? []
      : [
          `These checks only a person can run stay for a person; build no work around them:\n${checks.join('\n')}`,
        ];
  return [sentence(reason), ...findings, ...person, ...work].join('\n\n');
}

/**
 * Follows a review loop that stopped short of clean: the plan goes back to the planner with what the loop learned, in the same checkout, so implement, verify and review run again on top of the work already done; once the run planned again as often as it may, the run ends declined, asking nobody, with the reason, each finding still upheld, the real defects found outside the change, the files of the edits not pushed and what a person can do next on the card.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The reviewed state.
 * @param reason Why the loop stopped, with the findings left.
 * @returns The jump back to the planner, or the end of the run.
 */
async function stuck(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
  reason: string,
): Promise<Jump<'plan', z.infer<typeof Triaged>> | Jump<'ended', z.infer<typeof Halt>>> {
  const again = replanOf(state, learnedFrom(state, reason));
  if (again !== undefined) return new Jump('plan', again);
  const found = problem(errors, 'error_flow_declined', { reason });
  const last = state.rounds.at(-1);
  const left = { upheld: last?.upheld ?? [], files: last?.changedPaths ?? [] };
  const text = [blockedText(reason, left), ...outsideText(outsideFindings(state))];
  return halted(ports, context, state, text.join('\n\n'), found);
}

/**
 * Tells whether a loop that stopped short of clean still ships, since only a blocker blocks shipping: the run planned again as often as it may, and its last review read the change and upholds no blocker, so what is left goes to the verifier, listed as open before merge on a pull request ready for review, instead of ending the run. A review round stops on the tree the checks ran on; a fixer's refusal ships only the tree the last round saved, as `restored` puts back.
 * @param state The reviewed state.
 * @returns Whether the change goes on to the evidence before the verifier.
 */
function shipsOpen(state: z.infer<typeof Reviewed>): boolean {
  const last = state.rounds.at(-1);
  const replanned = (state.replan?.count ?? 0) >= maxReplans;
  return replanned && last !== undefined && last.unreviewed === null && !last.upheld.some(blocking);
}

/** What a workflow that reviews a change does after a review round or a fixer's reply, decided once for card.to-pr and card.revise: fix, check the change again, go on clean to the verifier, or stop short of clean with why. */
export type LoopNext =
  | { readonly kind: 'fix'; readonly state: z.infer<typeof Reviewed> }
  | { readonly kind: 'verify'; readonly state: z.infer<typeof Proved> }
  | { readonly kind: 'clean'; readonly state: z.infer<typeof Reviewed> }
  | { readonly kind: 'stuck'; readonly state: z.infer<typeof Reviewed>; readonly reason: string };

/**
 * Decides after a review round with nextRound, first adding the files the change touched beyond the plan to its paths: blocking findings go on to the fixer, also past `review_passes` while they shrink every round; clean goes on to the verifier, unless the round reviewed only a fix's changes, which first gets one full review; a review that could not read the change gets one more round by itself, and any other stop short of clean, growth, a tree seen before, the same findings again or rounds spent with findings that did not shrink, is stuck with what the loop learned.
 * @param ports The ports, for the review passes.
 * @param state The reviewed state.
 * @returns What the loop does next.
 */
export function afterRound(
  ports: Pick<CardPorts, 'limits'>,
  state: z.infer<typeof Reviewed>,
): LoopNext {
  const { growthRatio, extraFiles } = state.project.knobs;
  const limits = {
    ...reviewLimits,
    maxGrowthRatio: growthRatio,
    maxExtraFiles: extraFiles,
    passes: ports.limits.reviewPasses,
  };
  const next = nextRound(state.rounds, limits, state.plan.paths, state.replan?.rounds ?? 0);
  const wider = widened(state);
  if (next.continue) return { kind: 'fix', state: wider };
  const { stop } = next;
  if (stop.kind === 'clean') return cleared(wider, limits.passes);
  if (stop.kind === 'unreviewed' && state.extraRound !== true)
    return oneMoreRound({ ...wider, extraRound: true });
  return {
    kind: 'stuck',
    state: wider,
    reason: parkReason(stop, settled(state.rounds, state.rounds.length - 1).fix),
  };
}

/**
 * Decides after the fixer's reply: a fixed change goes back to verify, which runs the checks again before the next review, with what the fixer said kept on the round; a refusal keeps the fixer's edits and is stuck with the refusal, and so is a blocker or a major the fixer left, since only a minor finding may be left, so the plan goes back to the planner with it.
 * @param state The reviewed state the fixer worked on.
 * @param said The fixer's reply.
 * @returns Verify, or stuck.
 */
export function afterFix(
  state: z.infer<typeof Reviewed>,
  said: z.infer<typeof FixAnswer>,
): Extract<LoopNext, { readonly kind: 'verify' | 'stuck' }> {
  if ('refusal' in said)
    return {
      kind: 'stuck',
      state,
      reason: `My fixer could not fix every finding: ${said.refusal}`,
    };
  const loose = [
    ...(said.left ?? []).filter((entry) => !leftCauses.has(entry.cause)),
    ...heavyLeft(state, said),
  ];
  if (loose.length > 0)
    return {
      kind: 'stuck',
      state,
      reason: `My fixer could not fix every finding: ${loose.map((entry) => `${entry.id}: ${entry.reason}`).join(' ')}`,
    };
  const { verify: _verify, rounds, ...proved } = state;
  return { kind: 'verify', state: { ...proved, rounds: withChanged(rounds, said) } };
}

/**
 * The blockers and majors the fixer was sent and left anyway, whatever the cause it gives: the growth budget covers minor findings only, and a design the plan cannot hold goes back to the planner.
 * @param state The reviewed state the fixer worked on.
 * @param said The fixer's reply.
 * @returns The entries that leave such a finding.
 */
function heavyLeft(
  state: z.infer<typeof Reviewed>,
  said: { readonly left?: readonly z.infer<typeof LeftEntry>[] | undefined },
): readonly z.infer<typeof LeftEntry>[] {
  const sent = settled(state.rounds, state.rounds.length - 1).fix;
  const heavy = new Set(sent.filter(drives).map((finding) => finding.id));
  return (said.left ?? []).filter((entry) => heavy.has(entry.id));
}

/** What the fixer hears when it left a blocker or a major for the growth budget. */
const fixHeavyAsk =
  'left: a blocker or a major is never left for the growth budget, which covers minor findings only. Fix each one, also beyond the plan\'s files; leave one only with "cause": "design" when it needs a change to the approved design.';

/**
 * Sends a fixer that left a blocker or a major for the growth budget back once, telling it to fix them; a second such reply is read as a refusal, which sends the plan back to the planner.
 * @param stored The state the fixer step was stored with, which tells whether this reply is already the second try.
 * @param state The reviewed state the fixer worked on.
 * @param said The fixer's reply.
 * @param text The reply's text, kept for the agent to see.
 * @returns The jump back to the fixer, or undefined.
 */
function budgetAsked(
  stored: z.infer<typeof Reviewed>,
  state: z.infer<typeof Reviewed>,
  said: z.infer<typeof FixAnswer>,
  text: string,
): Jump<'fix', z.infer<typeof Reviewed>> | undefined {
  if ('refusal' in said || stored.reask?.step === 'fix') return undefined;
  const budget = heavyLeft(state, said).filter((entry) => entry.cause === 'budget');
  if (budget.length === 0) return undefined;
  const reask = { step: 'fix', problems: [fixHeavyAsk], reply: text.slice(0, reaskReplyLimit) };
  return new Jump('fix', { ...state, reask });
}

/**
 * Follows the review loop in card.to-pr: the fixer, verify, the evidence before the verifier, or, stuck, the planner with what the loop learned, and the end once the run planned again as often as it may; nobody is asked.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param next What the loop does next.
 * @returns The jump.
 */
async function followed(
  ports: CardPorts,
  context: LocalContext,
  next: LoopNext,
): Promise<
  Jump<
    'collect' | 'fix' | 'verify' | 'plan' | 'ended',
    | z.infer<typeof Reviewed>
    | z.infer<typeof Proved>
    | z.infer<typeof Triaged>
    | z.infer<typeof Halt>
  >
> {
  switch (next.kind) {
    case 'fix':
      return new Jump('fix', next.state);
    case 'verify':
      return new Jump('verify', next.state);
    case 'clean':
      return new Jump('collect', next.state);
    case 'stuck':
      return shipsOpen(next.state)
        ? new Jump('collect', { ...next.state, stopped: next.reason })
        : stuck(ports, context, next.state, next.reason);
    default:
      next satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Decides after a review round of card.to-pr with afterRound and follows it.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The jump to the fixer, the evidence, verify, the planner or the end.
 */
export async function decided(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<Result<Awaited<ReturnType<typeof followed>>, CallFailure>> {
  return ok(await followed(ports, context, afterRound(ports, state)));
}

/**
 * Follows a clean round: on to the verifier, or, when the round reviewed only what the last fix changed, back to verify for one full review of the whole change before the verifier; that review counts as a round like any other, and since only rounds before the last `review_passes` allows review only a fix, it never adds a round past that limit.
 * @param state The reviewed state.
 * @param passes The rounds `review_passes` allows.
 * @returns Clean, or verify.
 */
function cleared(state: z.infer<typeof Reviewed>, passes: number): LoopNext {
  const { rounds, project, slot } = state;
  const before = rounds.slice(0, -1);
  if (!reviewsFixOnly(before, passes, project.knobs.fullFirstReview, slot.saved))
    return { kind: 'clean', state };
  const { verify: _verify, ...proved } = state;
  return { kind: 'verify', state: proved };
}

/**
 * One more round of the review loop: back to the fixer, or to verify and a new review when the last review could not read the change.
 * @param state The reviewed state.
 * @returns Fix, or verify.
 */
function oneMoreRound(state: z.infer<typeof Reviewed>): LoopNext {
  if ((state.rounds.at(-1)?.unreviewed ?? null) === null) return { kind: 'fix', state };
  const { verify: _verify, ...proved } = state;
  return { kind: 'verify', state: proved };
}

/**
 * Reads the fixer's reply: a fixed change goes back to verify, which runs the checks again before the next review; a refusal keeps the fixer's edits and sends the plan back to the planner with the refusal, the findings upheld and the files the work changes, so a finding that needs another file or another approach gets a plan that covers it; once the run planned again as often as it may, a refusal with no blocker upheld puts the checkout back at the tree the last round saved and ships it held with those findings open, and any other ends the run; nobody is asked.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The fixer's reply.
 * @returns A jump to verify with the proved state, the jump to the planner, the jump that puts back the last reviewed tree, the end of the run once the run planned again as often as it may, the jump back to the fixer for a reply that does not match, or the failure.
 */
export async function fixed(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    Jump<
      'verify' | 'plan' | 'ended' | 'fix' | 'restore',
      | z.infer<typeof Proved>
      | z.infer<typeof Reviewed>
      | z.infer<typeof Triaged>
      | z.infer<typeof Halt>
    >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'fix', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const asked = budgetAsked(stored.value, read.value.state, read.value.value, reply.text);
  if (asked !== undefined) return ok(asked);
  const next = afterFix(read.value.state, read.value.value);
  if (next.kind === 'verify') return ok(new Jump('verify', next.state));
  if (shipsOpen(next.state) && next.state.slot.saved !== undefined)
    return ok(new Jump('restore', { ...next.state, stopped: next.reason }));
  return ok(await stuck(ports, context, next.state, next.reason));
}

/**
 * Puts the checkout back at the tree the last review round saved, the one the checks and that review read, over the edits of a fixer that refused, so a change that ships with findings open never carries edits no check saw.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state, whose checkout the last round saved.
 * @param signal Stops the reset.
 * @returns The state at the saved tree, or the failure.
 */
export async function restored(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewed>, CallFailure>> {
  const { saved } = state.slot;
  if (saved === undefined) throw new Error('only a checkout a round saved is put back');
  const path = await ports.place(context, state.project.repository, saved, signal);
  if (!path.ok) return path;
  return ok({ ...state, slot: { ...state.slot, path: path.value } });
}

/**
 * Keeps what the fixer said it changed on the round it fixed, cut at a word, so later rounds see what changed before them, and the line it gave each finding, for the commit the next round saves; an empty account or no lines keep nothing.
 * @param rounds The rounds so far, the last one being the one fixed.
 * @param said What the fixer said it changed, and its line for each finding it fixed.
 * @returns The rounds, the last one with the account and the lines.
 */
function withChanged(
  rounds: z.infer<typeof Reviewed>['rounds'],
  said: {
    readonly changed: string;
    readonly fixes: readonly z.infer<typeof FixLine>[];
    readonly left?: readonly z.infer<typeof LeftEntry>[] | undefined;
  },
): z.infer<typeof Reviewed>['rounds'] {
  const changed = cutAtWord(said.changed.trim(), roundChangedLimit);
  const last = rounds.at(-1);
  if (last === undefined) return rounds;
  const fixes = said.fixes.length === 0 ? {} : { fixes: [...said.fixes] };
  const ids = [...new Set((said.left ?? []).map((entry) => entry.id))].slice(0, 100);
  const left = ids.length === 0 ? {} : { left: ids };
  return [
    ...rounds.slice(0, -1),
    { ...last, ...(changed === '' ? {} : { changed }), ...fixes, ...left },
  ];
}

/**
 * Follows the answer to a review loop parked before this release: stop tells the card and ends the run; any other answer, or none, which the deploy that adopted the run leaves, goes back into the review loop's own decision with the person's instruction kept, as a loop that stops short of clean now does with no question.
 * shortcut: kept for runs waiting at the upgrade, remove once no unfinished run has one.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer, or null.
 * @returns The jump the review loop's decision takes, the end of the run, or the failure.
 */
export async function answered(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof ParkAnswer> | null,
): ReturnType<typeof decided> {
  const state = await carried(ports, context, 'park', Reviewed);
  if (!state.ok) return state;
  if (answer?.answer === 'stop') {
    const found = problem(errors, 'error_flow_stopped', {
      question: 'the question after the review',
    });
    return ok(await halted(ports, context, state.value, stoppedText, found));
  }
  await moved(ports, context, state.value, 'working', 'edgar');
  return decided(ports, context, heard(state.value, answer?.text));
}

/**
 * Follows the answer to an implementer parked before this release: no answer, which the deploy that adopted the run leaves, follows spent refusals as they now go with no question, back to the planner and declined once the run planned again as often as it may, when the last verify was a refusal, and otherwise, when no check ran, goes on to review as such a change now does, so its pull request names that as open before merge; one more round goes back to the implementer with the person's instruction kept, stop tells the card and ends the run. Which park it was is read from the last verify, never from the refusals, which an earlier park leaves behind.
 * shortcut: kept for runs waiting at the upgrade, remove once no unfinished run has one.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer, or null.
 * @returns A jump to the implementer, to review, to the planner or to the end, or the failure.
 */
export async function unblocked(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof RetryAnswer> | null,
): Promise<
  Result<
    Jump<
      'implement' | 'stage-review' | 'plan' | 'ended',
      | z.infer<typeof Slotted>
      | z.infer<typeof Reviewable>
      | z.infer<typeof Triaged>
      | z.infer<typeof Halt>
    >,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'blocked', Slotted);
  if (!state.ok) return state;
  if (answer === null) {
    const verified = await carried(ports, context, 'checked', z.union([Refused, Reviewable]));
    if (!verified.ok) return verified;
    if (!('refusal' in verified.value)) return ok(new Jump('stage-review', verified.value));
    const before = state.value.failures.at(-2);
    const repeated = before !== undefined && stalled(before, verified.value.refusal);
    return ok(await refusedOut(ports, context, state.value, verified.value, repeated));
  }
  if (answer.answer !== 'stop') {
    await moved(ports, context, state.value, 'working', 'edgar');
    return ok(new Jump('implement', heard(state.value, answer.text)));
  }
  const found = problem(errors, 'error_flow_stopped', {
    question: 'the question after the same problem came back',
  });
  return ok(await halted(ports, context, state.value, stoppedText, found));
}
