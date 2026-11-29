import {
  err,
  ok,
  problem,
  type CallFailure,
  type CheckRun,
  type Forge,
  type Result,
} from '@edgar/core';
import {
  Cancel,
  Jump,
  type DeployWatch,
  type LocalContext,
  type PullWatch,
  type StepContext,
} from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { pullTitle } from './body';
import { decideCi } from './ci';
import { deployWatchOf } from './deploy';
import { ciStoppedText, closedText, openedText, pullLink, pullsReady } from './messages';
import type { CardPorts } from './ports';
import { forgeOf } from './push';
import { carried, comment, current, halted, moved, teamOnly } from './steps';
import { Drafted, later, stop, type Halt, type PullClosed } from './state';

type DraftedState = z.infer<typeof Drafted>;

/**
 * Reads checks of a commit.
 * @param forge The forge.
 * @param state The drafted state.
 * @param sha The commit.
 * @param signal Stops the read.
 * @returns The finished checks, pending while any still runs, or the failure.
 */
async function finished(
  forge: Forge,
  state: DraftedState,
  sha: string,
  signal: AbortSignal,
): Promise<Result<readonly CheckRun[] | 'pending', CallFailure>> {
  const checks = await forge.checks(state.project.repository, sha, signal);
  if (!checks.ok) return checks;
  return checks.value.some((check) => check.verdict === 'pending') ? ok('pending') : checks;
}

/**
 * Waits on checks still running: the engine looks again later, until the CI stage has waited the minutes `ci_wait_minutes` allows since the draft opened, when the pull request stays a draft and the run tells the card why; a state drafted before the start was kept waits with no limit.
 * @param ports The ports, for the time and the limit.
 * @param state The drafted state.
 * @returns The stopped state, or the later the engine requeues.
 */
function pending(ports: CardPorts, state: DraftedState): Result<DraftedState, CallFailure> {
  const started = state.ci.startedAt === null ? Number.NaN : Date.parse(state.ci.startedAt);
  const waited = ports.now().getTime() - started;
  if (waited >= ports.limits.ciWaitMinutes * 60_000)
    return ok({ ...state, ci: { ...state.ci, stopped: { reason: 'timed_out', checks: [] } } });
  return err(later(problem(errors, 'error_ci_pending', { sha: state.head })));
}

/**
 * Re-runs the base commit's failing checks of the names failing on the head, once, and reads them on the next cycle, so a head failure is excused only by a fresh base run.
 * @param forge The forge.
 * @param state The drafted state.
 * @param head The head's finished checks.
 * @param signal Stops the calls.
 * @returns The CI progress with the base, pending while the base checks run, or the failure.
 */
async function based(
  forge: Forge,
  state: DraftedState,
  head: readonly CheckRun[],
  signal: AbortSignal,
): Promise<Result<DraftedState['ci'] | 'pending', CallFailure>> {
  const failing = new Set(
    head.filter((check) => check.verdict !== 'passed').map((check) => check.name),
  );
  if (failing.size === 0 || state.ci.base !== null) return ok(state.ci);
  const base = await finished(forge, state, state.slot.base, signal);
  if (!base.ok) return base;
  if (base.value === 'pending') return ok('pending');
  if (state.ci.baseRerun) return ok({ ...state.ci, base: [...base.value] });
  for (const check of base.value.filter(
    (entry) => failing.has(entry.name) && entry.verdict !== 'passed',
  )) {
    const rerun = await forge.rerun(state.project.repository, check.id, signal);
    if (!rerun.ok) return rerun;
  }
  return ok({ ...state.ci, baseRerun: true });
}

/**
 * Re-runs head checks and counts each rerun by name.
 * @param forge The forge.
 * @param state The drafted state.
 * @param ids The checks to rerun.
 * @param head The head's checks, to name them.
 * @param signal Stops the calls.
 * @returns The reruns spent, or the failure.
 */
async function rerun(
  forge: Forge,
  state: DraftedState,
  ids: readonly string[],
  head: readonly CheckRun[],
  signal: AbortSignal,
): Promise<Result<Record<string, number>, CallFailure>> {
  const reruns = { ...state.ci.reruns };
  for (const check of head.filter((entry) => ids.includes(entry.id))) {
    const done = await forge.rerun(state.project.repository, check.id, signal);
    if (!done.ok) return done;
    reruns[check.name] = (reruns[check.name] ?? 0) + 1;
  }
  return ok(reruns);
}

/**
 * One CI cycle on the head commit: waits for its checks within `ci_wait_minutes`, re-runs base and flaky checks up to `max_repairs` times each, and records the ready or stop decision; a cycle after the decision passes the state on.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @param signal Stops the calls.
 * @returns The state with the CI progress, a later, or the stop.
 */
export async function cycled(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState, CallFailure>> {
  if (state.ci.ready !== null || state.ci.stopped !== null) return ok(state);
  const project = await current(ports, context, state);
  if (!project.ok) return project;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const head = await finished(forge.value, state, state.head, signal);
  if (!head.ok) return head;
  if (head.value === 'pending') return pending(ports, state);
  const ci = await based(forge.value, state, head.value, signal);
  if (!ci.ok) return ci;
  if (ci.value === 'pending') return pending(ports, state);
  const reruns = new Map(Object.entries(ci.value.reruns));
  const input = {
    head: head.value,
    base: ci.value.base ?? undefined,
    reruns,
    maxReruns: ports.limits.maxRepairs,
    ci: state.project.ci,
    verify: state.verify.verdict,
  };
  const action = decideCi(input).action;
  switch (action.kind) {
    case 'wait':
      return pending(ports, state);
    case 'rerun': {
      const spent = await rerun(forge.value, state, action.checks, head.value, signal);
      return spent.ok ? ok({ ...state, ci: { ...ci.value, reruns: spent.value } }) : spent;
    }
    case 'ready':
      return ok({
        ...state,
        ci: {
          ...ci.value,
          ready: { ...action, flaky: [...action.flaky], baseFailing: [...action.baseFailing] },
        },
      });
    case 'stop': {
      const stopped = { reason: action.reason, checks: action.failures.map((check) => check.name) };
      return ok({ ...state, ci: { ...ci.value, stopped } });
    }
    default:
      action satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Sends a CI stage that reran checks and has not decided back to its last cycle, so a check gets every rerun `max_repairs` allows; a decided stage goes on.
 * @param state The drafted state after a cycle.
 * @returns The jump to the last cycle, or the same state.
 */
export function recycled(
  state: DraftedState,
): Result<DraftedState | Jump<'ci-3', DraftedState>, CallFailure> {
  const decided = state.ci.ready !== null || state.ci.stopped !== null;
  return ok(decided ? state : new Jump('ci-3', state));
}

/**
 * Tells the card the pull request is open, in words that fit what checked it.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The drafted state.
 * @returns The same state.
 */
export async function opened(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
): Promise<Result<DraftedState, CallFailure>> {
  const link = pullLink(state.project.repository, state.pull);
  const text = openedText(link, state.verify.verdict, state.project.ci);
  await comment(ports, context, state, 'opened', text);
  return ok(state);
}

/**
 * Marks the draft ready once CI decided so, and leaves a draft CI stopped as it is for the next step to report; a cycle that never decided ends the run.
 * @param ports The ports.
 * @param state The drafted state after the CI cycles.
 * @param signal Stops the call.
 * @returns The state, or the failure.
 */
export async function readied(
  ports: CardPorts,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  if (state.ci.stopped !== null) return ok(state);
  if (state.ci.ready === null)
    return err(stop(problem(errors, 'error_ci_stopped', { reason: 'undecided', checks: 'none' })));
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const made = await forge.value.ready(state.project.repository, state.pull.number, signal);
  return made.ok ? ok(state) : made;
}

/**
 * What the merge wait watches: the forge mount, repository and pull request.
 * @param state The ready state.
 * @returns The watch, the input the engine's pull watcher reads.
 */
function watchOf(state: DraftedState): z.infer<typeof PullWatch> {
  return {
    mount: state.project.mount,
    repository: state.project.repository,
    number: state.pull.number,
  };
}

/**
 * After the ready step: a pull request CI stopped tells the card why and ends the run; a ready one moves the card to review, queues the Slack notice and gives the merge wait its watch.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment or notice joins.
 * @param state The drafted state after the ready step.
 * @returns The watch, or the jump that ends the run.
 */
export async function watched(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
): Promise<Result<z.infer<typeof PullWatch> | Jump<'ended', z.infer<typeof Halt>>, CallFailure>> {
  const link = pullLink(state.project.repository, state.pull);
  const { stopped } = state.ci;
  if (stopped !== null) {
    const checks = stopped.checks.join(', ') || 'none';
    const found = problem(errors, 'error_ci_stopped', { reason: stopped.reason, checks });
    const said = { event: 'ci_stopped', text: ciStoppedText(link, stopped) };
    return ok(await halted(ports, context, state, said, found));
  }
  const { repository } = state.project;
  const pull = {
    repository,
    number: state.pull.number,
    url: state.pull.url,
    title: pullTitle(state.plan),
  };
  await moved(ports, context, state, 'review');
  await ports.notify(context, pullsReady(state.input, state.plan, pull), 'pulls_ready');
  return ok(watchOf(state));
}

/**
 * Tells the card the forge's word: merged, which moves the card to testing and waits for the fix to run when the project names its releases and the forge named the merge commit, or else goes to the last step; or closed without a merge, which hands the problem to the last step.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param closed What the merge wait received.
 * @returns The deploy watch, the jump to the last step with the merge or the halt, or the failure.
 */
export async function merged(
  ports: CardPorts,
  context: LocalContext,
  closed: z.infer<typeof PullClosed>,
): Promise<
  Result<
    z.infer<typeof DeployWatch> | Jump<'ended', z.infer<typeof PullClosed> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'watch', Drafted);
  if (!state.ok) return state;
  const link = pullLink(state.value.project.repository, closed);
  await comment(ports, context, state.value, closed.state, closedText(link, closed.state));
  if (closed.state !== 'merged')
    return ok(
      new Jump('ended', { halt: problem(errors, 'error_pull_closed', { number: closed.number }) }),
    );
  await moved(ports, context, state.value, 'testing');
  return ok(deployWatchOf(ports, state.value, closed) ?? new Jump('ended', closed));
}

/**
 * The last step: a merged pull request ends the run succeeded, a card triage or the planner declined ends it cancelled with the reason, and any other halt ends it with its problem after its comment was owed.
 * @param outcome The forge's word, or the halt an earlier step handed on.
 * @returns The forge's word, the cancel, or the stop.
 */
export function ended(
  outcome: z.infer<typeof PullClosed> | z.infer<typeof Halt>,
): Result<z.infer<typeof PullClosed> | Cancel, CallFailure> {
  if (!('halt' in outcome)) return ok(outcome);
  if (outcome.halt.code === 'error_flow_declined') return ok(new Cancel(outcome.halt));
  return err(stop(outcome.halt));
}
