import { err, ok, problem, type CallFailure, type Problem, type Result } from '@edgar/core';
import type { StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import type { CardPorts } from '../shared/ports';
import { Proved, Refused, Reviewable, diffLimit } from '../shared/state';
import {
  againstBase,
  dueChecks,
  runChecks,
  type CheckOutcome,
  type ProjectCheck,
  type VerifyOutcome,
} from '../verdicts/verify';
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
 * Runs the checks that apply to the change, then each failed one on the base commit; a project whose checks all skip this change passes with none run.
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
  if (due.value.length === 0 && state.project.checks.length > 0)
    return ok({ verdict: 'passed', checks: [] });
  const ran = await runChecks(due.value, ports.checks(state.slot), signal);
  return ok(
    ran.verdict === 'failed'
      ? await againstBase(ran, state.project.checks, ports.baseline(state.slot), signal)
      : ran,
  );
}

/** The check problems a refused verify is named by in place of `error_verify_failed`, since no change to the code fixes them: a command the checkout lacks, and a run's slot environment the worker could not get. */
const stoppingProblems: ReadonlySet<string> = new Set([
  'error_check_command_missing',
  'error_slot_environment_failed',
  'error_slot_environment_busy',
]);

/** The check problem that makes verify wait and run again rather than refuse: a slot environment another run holds, such as the only stack slot of the project. */
const busyProblem = 'error_slot_environment_busy';

/**
 * The wait of a step whose checks could not start because another run holds their slot environment; failing the step as temporary makes the run wait and check again.
 * @param checks The checks' outcomes.
 * @returns The temporary failure, or undefined when no check waited.
 */
export function busyWait(checks: readonly CheckOutcome[]): (Problem & CallFailure) | undefined {
  const busy = checks.find((check) => check.problem?.code === busyProblem)?.problem;
  if (busy === undefined) return undefined;
  return { ...busy, kind: 'unavailable', retry: 'temporary', progress: 'not_sent' };
}

/**
 * Runs the project's checks; only all passed, or no checks at all, goes on with the change's diff for the reviewer, a refusal from the base proof passes through, and a slot environment another run holds fails the step as temporary, so the run waits and verifies again.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The proved or refused state.
 * @param signal Stops the checks and the read of the tree.
 * @returns The state with the outcome and the diff, the refusal, or the stop.
 */
export async function verified(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Proved> | z.infer<typeof Refused>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewable> | z.infer<typeof Refused>, CallFailure>> {
  if ('refusal' in state) return ok(state);
  const project = await current(ports, context, state);
  if (!project.ok) return project;
  const checked = await checkedOutcome(ports, state, signal);
  if (!checked.ok) return checked;
  const outcome = checked.value;
  const wait = busyWait(outcome.checks);
  if (wait !== undefined) return err(wait);
  const checks = outcome.checks.map(
    ({ name, verdict, exitCode, failsOnBase, advisory, seconds }) => ({
      name,
      verdict,
      exitCode,
      ...(failsOnBase === true ? { failsOnBase } : {}),
      ...(advisory === true ? { advisory } : {}),
      ...(seconds === undefined ? {} : { seconds }),
    }),
  );
  const verdict = outcome.verdict;
  if (verdict === 'passed' || verdict === 'no_checks') {
    const tree = await ports.tree(state.slot, signal);
    if (!tree.ok) return tree;
    return ok({ ...state, verify: { verdict, checks }, diff: bounded(tree.value.text) });
  }
  const named = checks
    .filter(
      (check) =>
        check.verdict !== 'passed' && check.failsOnBase !== true && check.advisory !== true,
    )
    .map((check) => `${check.name} (${check.verdict})`)
    .join(', ');
  const outputs = outcome.checks.flatMap(({ name, output, failsOnBase, advisory, seconds }) =>
    output === undefined || output === '' || failsOnBase === true || advisory === true
      ? []
      : [{ check: name, tail: output, ...(seconds === undefined ? {} : { seconds }) }],
  );
  const { proof: _proof, test: _test, ...slotted } = state;
  const stopped = outcome.checks.find(
    (check) => check.problem !== undefined && stoppingProblems.has(check.problem.code),
  )?.problem;
  const found = stopped ?? problem(errors, 'error_verify_failed', { checks: named });
  return ok({ ...refused(slotted, found, outputs), verify: { verdict, checks } });
}
