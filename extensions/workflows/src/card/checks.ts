import {
  err,
  ok,
  problem,
  type CallFailure,
  type Problem,
  type ProviderError,
  type Result,
} from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import type { CardPorts } from '../shared/ports';
import { FixedPaths, Proved, Refused, Reviewable, diffLimit } from '../shared/state';
import {
  againstBase,
  brokenEnvironment,
  dueChecks,
  hostFault,
  runChecks,
  type CheckOutcome,
  type ProjectCheck,
  type VerifyOutcome,
} from '../verdicts/verify';
import { reviewsFixOnly } from '../verdicts/review';
import { unresolvedDependencies } from '../dependencies/check';
import { current } from './guards';
import { refused } from './implement';

/**
 * Cuts a diff at the last line that fits the reviewer's limit.
 * @param text The diff.
 * @returns The diff, or its head, and whether it was cut.
 */
export function bounded(text: string): z.infer<typeof Reviewable>['diff'] {
  if (text.length <= diffLimit) return { text, cut: false };
  const end = text.lastIndexOf('\n', diffLimit);
  return { text: text.slice(0, end > 0 ? end : diffLimit), cut: true };
}

/**
 * Lists the project's checks that apply to the change; the tree is read for the changed paths only when a check watches some.
 * @param ports The ports.
 * @param state The proved state.
 * @param signal Stops the read of the tree.
 * @returns The checks to run, or the failure to read the tree.
 */
async function applying(
  ports: CardPorts,
  state: z.infer<typeof Proved>,
  signal: AbortSignal,
): Promise<Result<readonly ProjectCheck[], CallFailure>> {
  const { checks } = state.project;
  if (checks.every((check) => check.paths === undefined || check.paths.length === 0))
    return ok(checks);
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  return ok(dueChecks(checks, state.slot.path, tree.value.changed));
}

/**
 * Runs the checks that apply to the change, then each failed one on the base commit, unless it passed there earlier in the run; a project whose checks all skip this change ran none, which is `no_checks`, never passed.
 * @param ports The ports.
 * @param state The proved state.
 * @param signal Stops the checks.
 * @returns The outcome, or the failure to read the tree.
 */
async function checkedOutcome(
  ports: CardPorts,
  state: z.infer<typeof Proved>,
  signal: AbortSignal,
): Promise<Result<VerifyOutcome, CallFailure>> {
  const due = await applying(ports, state, signal);
  if (!due.ok) return due;
  const ran = await runChecks(due.value, ports.checks(state.slot), signal);
  if (ran.verdict !== 'failed') return ok(ran);
  const passed = new Set(state.basePassed);
  const baseline = ports.baseline(state.slot);
  return ok(await againstBase(ran, state.project.checks, baseline, passed, signal));
}

/**
 * Adds the checks that passed on the base commit in this verify to those the run already knows passed there, so no later verify of the run runs them there again.
 * @param state The proved state.
 * @param outcome The checks' outcome.
 * @returns The state, with the names when any passed there.
 */
function rememberBase(
  state: z.infer<typeof Proved>,
  outcome: VerifyOutcome,
): z.infer<typeof Proved> {
  const passed = outcome.checks.filter((check) => check.passesOnBase === true);
  if (passed.length === 0) return state;
  const names = new Set([...(state.basePassed ?? []), ...passed.map((check) => check.name)]);
  return { ...state, basePassed: [...names] };
}

/**
 * Tells whether a check's result is the change's to answer for: not one already failing on the base commit, not an advisory one, and not one the host lacks the program of.
 * @param check The check's outcome.
 * @returns True when a failure of it is the change's.
 */
function blamed(check: CheckOutcome): boolean {
  return check.failsOnBase !== true && check.advisory !== true && !hostFault(check);
}

/** The check problems a refused verify is named by in place of `error_verify_failed`, since no change to the code fixes them: a run's slot environment the worker could not get. A check whose program the host lacks is no refusal: `runChecks` counts it as unproved. */
const stoppingProblems: ReadonlySet<string> = new Set([
  'error_slot_environment_failed',
  'error_slot_environment_busy',
]);

/** The check problem that makes verify wait and run again rather than refuse: a slot environment another run holds, such as the only stack slot of the project. */
const busyProblem = 'error_slot_environment_busy';

/**
 * The wait of a step whose checks could not start because another run holds their slot environment; failing the step as temporary and queued makes the run wait and check again until its deadline, since the other run may hold it for days.
 * @param checks The checks' outcomes.
 * @returns The temporary failure, or undefined when no check waited.
 */
export function busyWait(checks: readonly CheckOutcome[]): (Problem & CallFailure) | undefined {
  const busy = checks.find((check) => check.problem?.code === busyProblem)?.problem;
  if (busy === undefined) return undefined;
  return { ...busy, kind: 'unavailable', retry: 'temporary', progress: 'not_sent', queued: true };
}

/** Which lines of a change the dependency check judges: every line it added, none, or only those also added since a commit, such as the head a fix started from. */
export type DependencyLines = 'change' | 'none' | { readonly since: string };

/**
 * Refuses a change whose added manifest lines ask for a dependency version no release in its registry satisfies, before any check runs on it.
 * @param ports The ports.
 * @param context The step's context, which a package left unjudged is heard with.
 * @param state The proved state.
 * @param signal Stops the reads and the registry calls.
 * @param since The commit only lines also added since are judged from, if any.
 * @returns The refusal, undefined when every requirement resolves, or the failure, temporary while a registry cannot answer.
 */
async function pinned(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Proved>,
  signal: AbortSignal,
  since: string | undefined,
): Promise<Result<z.infer<typeof Refused> | undefined, CallFailure>> {
  const unread = (failure: ProviderError) => {
    ports.unjudged(context, failure);
  };
  const found = await unresolvedDependencies({ ...ports, unread }, state.slot, signal, since);
  if (!found.ok) return found;
  if (found.value === undefined) return ok(undefined);
  const { proof: _proof, test: _test, ...slotted } = state;
  return ok(refused(slotted, found.value));
}

/**
 * Runs the project's checks, and each failed one once more on the base commit, after a retry that starts here took over the checkout it goes on in; a change that asks for a dependency version no registry has is refused first, unless the caller judges only the checks; only all passed, or no checks at all, goes on with the change's diff for the reviewer, a refusal from the base proof passes through, and a slot environment another run holds fails the step as temporary, so the run waits and verifies again.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The proved or refused state.
 * @param signal Stops the checks and the read of the tree.
 * @param dependencies Which added lines the dependency check judges: every line of the change unless the caller says otherwise.
 * @returns The state with the outcome and the diff, the refusal, or the stop.
 */
export async function verified(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Proved> | z.infer<typeof Refused>,
  signal: AbortSignal,
  dependencies: DependencyLines = 'change',
): Promise<Result<z.infer<typeof Reviewable> | z.infer<typeof Refused>, CallFailure>> {
  const borrowed = await ports.borrow(context, state.slot);
  if (!borrowed.ok) return borrowed;
  if ('refusal' in state) return ok(state);
  const project = await current(ports, context, state, signal);
  if (!project.ok) return project;
  const since = typeof dependencies === 'string' ? undefined : dependencies.since;
  const unresolved =
    dependencies === 'none' ? ok(undefined) : await pinned(ports, context, state, signal, since);
  if (!unresolved.ok) return unresolved;
  if (unresolved.value !== undefined) return ok(unresolved.value);
  const checked = await checkedOutcome(ports, state, signal);
  if (!checked.ok) return checked;
  const outcome = checked.value;
  const wait = busyWait(outcome.checks);
  if (wait !== undefined) return err(wait);
  return judged(ports, rememberBase(state, outcome), outcome, signal);
}

/**
 * Reads what the fixer changed since the commit the last review round saved, once, after any round: the paths it changed, for the bouncer to know which recorded reproductions still stand, and, when the next round reviews only the fix, its diff, so the reviewer reviews only that. A first round, a run with no saved commit, or a saved commit that cannot be read reads nothing, and a fix that changed more paths than a round keeps, or one too long to keep, keeps none.
 * @param ports The ports.
 * @param state The proved state.
 * @param signal Stops the read of the tree.
 * @returns The diff since the last round when the next round reviews only the fix, and the paths, or nothing.
 */
async function sinceLastRound(
  ports: CardPorts,
  state: z.infer<typeof Proved>,
  signal: AbortSignal,
): Promise<Pick<z.infer<typeof Reviewable>, 'delta' | 'fixedPaths'>> {
  const { path, saved } = state.slot;
  if (saved === undefined || state.rounds.length === 0) return {};
  const tree = await ports.tree({ path, base: saved }, signal);
  if (!tree.ok) return {};
  const { changed, text } = tree.value;
  const paths = FixedPaths.safeParse(changed);
  const fixedPaths = paths.success ? { fixedPaths: paths.data } : {};
  const passes = ports.limits.reviewPasses;
  const fullFirst = state.project.knobs.fullFirstReview;
  if (!reviewsFixOnly(state.rounds, passes, fullFirst, saved)) return fixedPaths;
  return { delta: bounded(text), ...fixedPaths };
}

/** The mark of a check that fails on the base commit another way, so the environment the checks run in is broken. */
const brokenOnBase: { readonly failsOnBaseDifferently: true } = { failsOnBaseDifferently: true };

/**
 * Reads the checks' outcome: all passed, or no checks at all, goes on with the change's diff for the reviewer; otherwise the change is refused, by a check that could not start, by checks that fail without the change too, or by the failed checks.
 * @param ports The ports.
 * @param state The proved state.
 * @param outcome The checks' outcome.
 * @param signal Stops the read of the tree.
 * @returns The state with the outcome and the diff, or the refusal.
 */
async function judged(
  ports: CardPorts,
  state: z.infer<typeof Proved>,
  outcome: VerifyOutcome,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewable> | z.infer<typeof Refused>, CallFailure>> {
  const checks = outcome.checks.map(
    ({ name, verdict, exitCode, failsOnBase, baseOutput, baseLines, advisory, seconds }) => ({
      name,
      verdict,
      exitCode,
      ...(failsOnBase === true ? { failsOnBase } : {}),
      ...(baseOutput === undefined ? {} : brokenOnBase),
      ...(baseLines === undefined ? {} : { baseLines }),
      ...(advisory === true ? { advisory } : {}),
      ...(seconds === undefined ? {} : { seconds }),
    }),
  );
  const verdict = outcome.verdict;
  if (verdict === 'passed' || verdict === 'no_checks' || verdict === 'unproved') {
    const tree = await ports.tree(state.slot, signal);
    if (!tree.ok) return tree;
    const since = await sinceLastRound(ports, state, signal);
    return ok({ ...state, verify: { verdict, checks }, diff: bounded(tree.value.text), ...since });
  }
  const named = outcome.checks
    .filter((check) => check.verdict !== 'passed' && blamed(check))
    .map((check) => `${check.name} (${check.verdict})`)
    .join(', ');
  const outputs = outcome.checks.flatMap((check) =>
    check.output === undefined || check.output === '' || !blamed(check)
      ? []
      : [
          {
            check: check.name,
            tail: check.output,
            ...(check.seconds === undefined ? {} : { seconds: check.seconds }),
          },
        ],
  );
  const { proof: _proof, test: _test, ...slotted } = state;
  const stopped = outcome.checks.find(
    (check) => check.problem !== undefined && stoppingProblems.has(check.problem.code),
  )?.problem;
  const found =
    stopped ??
    brokenEnvironment(outcome.checks) ??
    problem(errors, 'error_verify_failed', { checks: named });
  return ok({ ...refused(slotted, found, outputs), verify: { verdict, checks } });
}
