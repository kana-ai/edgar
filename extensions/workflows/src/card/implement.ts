import { err, ok, problem, type CallFailure, type Problem, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { planRejectedText, prose } from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import {
  Implemented,
  type Halt,
  Planned,
  Proved,
  Refused,
  Slotted,
  stop,
  Triaged,
  maxReplans,
  noWork,
} from '../shared/state';
import { current, teamOnly } from './guards';
import { outsideFindings, personFindings } from '../verdicts/review';
import { halted } from './tracker';
import { carried, Reply, reread } from '../shared/reply';

/**
 * Makes the run's checkout at the base: the run input's when given, else the default branch's head now, reset there over anything it held, since no work of the run is there yet or, for a run that starts again after a pull request it waited for merged or after its checkout did not hold its base, the implementer makes it again; a retried step whose setup wrote files while the head moved is put at the new head too. A replanned run keeps the checkout, with the work already in it, and the questions it had.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The planned state.
 * @param signal Stops the reads.
 * @returns The state with the slot, or the failure.
 */
export async function slotted(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Planned>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Slotted>, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const project = await current(ports, context, state, signal);
  if (!project.ok) return project;
  if (state.replan !== null) {
    const { slot, asked, instructions } = state.replan;
    return ok({ ...state, slot, failures: [], rounds: [], asked, instructions, work: noWork });
  }
  const { mount, repository, defaultBranch } = state.project;
  const forge = ports.forges.get(mount);
  if (forge === undefined) return err(stop(problem(errors, 'error_forge_unknown', { mount })));
  const head =
    state.input.base === null
      ? await forge.head(repository, defaultBranch, signal)
      : ok(state.input.base);
  if (!head.ok) return head;
  if (head.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: defaultBranch })));
  const path = await ports.place(context, repository, head.value, signal);
  if (!path.ok) return path;
  const at = state.input.base === null ? { at: ports.now().toISOString() } : {};
  const slot = { path: path.value, base: head.value, ...at };
  return ok({
    ...state,
    slot,
    failures: [],
    rounds: [],
    asked: [],
    instructions: [],
    work: noWork,
  });
}

/** The triaged state's fields alone: parsing a later stage's state with it drops what that stage added. */
const triagedFields = z.object(Triaged.shape);

/**
 * Keeps what triage, the analyst and earlier decisions found, for a plan made again: every field of the triaged state, and none a later stage added.
 * @param state A state past triage, which holds every field of the triaged state, so a failure to read it back is a bug.
 * @returns The triaged state.
 */
function triagedOf(state: z.infer<typeof Triaged>): z.infer<typeof Triaged> {
  return triagedFields.parse(state);
}

/**
 * Sends the plan back to the planner with what the run learned, in the same checkout, so the next plan builds on the work already there, keeping every check only a person can run that a review upheld, so the new plan's change is still held for them, and every real defect outside the change the bouncer found, so the card and the pull request still name it; the run plans again at most `maxReplans` times, for every reason together.
 * @param state A state past the checkout, whose plan goes back.
 * @param reason What the run learned, which the planner reads.
 * @returns The triaged state for the planner, or undefined once the run planned again as often as it may.
 */
export function replanOf(
  state: z.infer<typeof Slotted>,
  reason: string,
): z.infer<typeof Triaged> | undefined {
  const count = (state.replan?.count ?? 0) + 1;
  if (count > maxReplans) return undefined;
  const { plan, slot, asked, instructions } = state;
  const rounds = (state.replan?.rounds ?? 0) + state.rounds.length;
  const replan = { reason, previous: plan.summary, slot, asked, instructions, count, rounds };
  const personChecks = personFindings(state);
  const outsideDefects = outsideFindings(state);
  return {
    ...triagedOf(state),
    replan,
    ...(personChecks.length === 0 ? {} : { personChecks }),
    ...(outsideDefects.length === 0 ? {} : { outsideDefects }),
  };
}

/** What the implementer answers: the test it added, what of the plan it left undone, a commit message and notes for the pull request, or why the plan is wrong. */
const ImplementAnswer = z.union([
  Implemented.pick({ test: true }).extend({
    notDone: z.array(prose(300)).max(20).default([]),
    commitMessage: prose(72).optional(),
    notes: prose(2000).optional(),
    proofSkipped: prose(300).optional(),
  }),
  z.strictObject({ replan: prose(1000) }),
]);

/**
 * Reads the test the implementer says it added, keeping its commit message and notes; work it says it left undone is refused with how many parts it listed, so the checks' decision sends it back while the list shrinks and plans again when it does not or the attempts run out; a plan it found wrong goes back to planning with the reason, keeping what triage, the analyst and earlier decisions found, and ends the run with a comment once the run planned again as often as it may; a reply that does not match goes back to the implementer once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param reply The implementer's reply.
 * @returns The state with the test, a jump back to the plan or to the end, or the stop.
 */
export async function implemented(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Implemented>
    | Jump<
        'plan' | 'implement' | 'checked' | 'ended',
        | z.infer<typeof Implemented>
        | z.infer<typeof Triaged>
        | z.infer<typeof Slotted>
        | z.infer<typeof Refused>
        | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'implement', Slotted);
  if (!stored.ok) return stored;
  const read = reread('implement', reply, ImplementAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: named, state } = read.value;
  if ('test' in named) {
    const work = {
      commitMessage: named.commitMessage ?? null,
      notes: named.notes ?? null,
      proofSkipped: named.proofSkipped ?? null,
    };
    if (named.notDone.length === 0) return ok({ ...state, work, test: named.test });
    const found = problem(errors, 'error_work_unfinished', { items: named.notDone.join('; ') });
    const refusal = { code: found.code, message: found.message, undone: named.notDone.length };
    return ok(new Jump('checked', { ...state, work, refusal, outputs: [] }));
  }
  const reason = named.replan;
  const again = replanOf(state, reason);
  if (again !== undefined) return ok(new Jump('plan', again));
  const found = problem(errors, 'error_plan_rejected', { reason });
  return ok(await halted(ports, context, state, planRejectedText(reason), found));
}

/**
 * Records a refusal the implementer can act on.
 * @param state The state without the step's own fields.
 * @param found The problem.
 * @param outputs The end of each failed check's output, when checks refused it.
 * @returns The refused state.
 */
export function refused(
  state: z.infer<typeof Slotted>,
  found: Problem,
  outputs: z.infer<typeof Refused>['outputs'] = [],
): z.infer<typeof Refused> {
  return { ...state, refusal: { code: found.code, message: found.message }, outputs };
}

/** The code the tree port refuses a checkout with when it does not hold its base commit. */
export const offBaseCode = 'error_checkout_off_base';

/** The planned state's fields alone: parsing a later stage's state with it drops what that stage added. */
export const plannedFields = z.object(Planned.shape);

/**
 * Sends a run whose checkout did not hold its base commit back to a fresh checkout of the base, keeping the plan, once a run; the plan's replan count starts again there, as on a rebase, which `reslotted` lets happen only once a run, so the replans stay bounded.
 * @param state The state past the checkout.
 * @returns The jump to the checkout.
 */
export function reslotOf(state: z.infer<typeof Slotted>): Jump<'slot', z.infer<typeof Planned>> {
  return new Jump<'slot', z.infer<typeof Planned>>('slot', {
    ...plannedFields.parse(state),
    replan: null,
    reslotted: true,
  });
}

/**
 * Reads the tree port's refusal of a checkout that does not hold its base commit, for a run that has not gone back to a fresh checkout for it yet.
 * @param state The implemented state.
 * @param failure The tree port's failure.
 * @returns The refusal to record, or undefined for any other failure or a run that went back already.
 */
function offBase(
  state: z.infer<typeof Implemented>,
  failure: CallFailure,
): z.infer<typeof Refused>['refusal'] | undefined {
  if (state.reslotted === true || !('code' in failure) || failure.code !== offBaseCode)
    return undefined;
  const message =
    'message' in failure && typeof failure.message === 'string' ? failure.message : '';
  return { code: offBaseCode, message };
}

/**
 * Refuses a change that changed nothing, so no check, review or fix runs on it, and a checkout that does not hold its base commit, which the checks' decision sends back to a fresh checkout once a run and which fails the step after that; else proves a fix's named test fails on the base commit, for a card with one of the project's bug labels or a fix whose plan names a test; a feature's new test has nothing to fail on. A test that passes there, or could not run, is refused with a sentence the implementer can act on.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The implemented state.
 * @param signal Stops the test.
 * @returns The state with the fact, or the stop.
 */
export async function proved(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Implemented>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Proved> | z.infer<typeof Refused>, CallFailure>> {
  const project = await current(ports, context, state, signal);
  if (!project.ok) return project;
  const { test, ...rest } = state;
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) {
    const refusal = offBase(state, tree.error);
    return refusal === undefined ? tree : ok({ ...rest, refusal, outputs: [] });
  }
  if (tree.value.changed.length === 0)
    return ok(refused(rest, problem(errors, 'error_change_empty')));
  const bugLabels = new Set(project.value.bugLabels.map((label) => label.toLowerCase()));
  const bug = state.input.item.labels.some((label) => bugLabels.has(label.toLowerCase()));
  const fix = state.plan.type.includes('fix') && state.plan.tests.length > 0;
  if (!bug && !fix) return ok({ ...state, proof: 'not_a_bug' });
  if (test === null) return ok(refused(rest, problem(errors, 'error_base_test_missing')));
  const exit = await ports.onBase(state.slot, test, signal);
  const verdict =
    !exit.ok || exit.value.timedOut || exit.value.exitCode === null
      ? 'unavailable'
      : exit.value.exitCode === 0
        ? 'passed'
        : 'failed';
  if (verdict === 'failed') return ok({ ...state, proof: 'fails_on_base' });
  const found = problem(errors, 'error_base_unproven', {
    test: test.name,
    outcome: verdict === 'passed' ? 'passes' : 'could not run',
  });
  return ok(refused(rest, found));
}
