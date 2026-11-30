import {
  err,
  ok,
  operationId,
  problem,
  type CallFailure,
  type NoticePull,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { decided } from '../card/loop';
import { freeze, type Plan } from '../card/plan';
import { forgeOf, pushed, pushFound, type PushTarget } from '../card/push';
import { carried, commentSlot, halted, teamOnly } from '../card/steps';
import { reviewDone } from '../shared/messages';
import type { CardPorts, SlotFacts } from '../shared/ports';
import {
  commitId,
  Halt,
  noWork,
  Proved,
  Refused,
  Reviewable,
  Reviewed,
  RunInput,
  stop,
  type ProjectFacts,
} from '../shared/state';

/** The pull request pr.review works on: its number, link, branch, and the head it checked out, which a fix is pushed onto. */
const ReviewedPull = z.strictObject({
  number: z.int().min(1),
  url: z.string(),
  branch: z.string().min(1),
  head: commitId,
});

/** After the checkout of the pull request's head with its base merged in: card.to-pr's state before its checks, with the pull request. */
export const Opened = Proved.extend({ pull: ReviewedPull });

/** A pull request the run cannot review, with its number and why. */
export const Unreviewable = z.strictObject({
  input: RunInput,
  number: z.int().min(1),
  reason: z.string().min(1),
});

const pullNumber = /#([1-9][0-9]{0,9})$/;

/**
 * Builds card.to-pr's state before its checks from a person's pull request: its change stands in for the plan, so the checks, the review loop and the fixer read it as they read Edgar's own.
 * @param input The run input, whose item is the pull request.
 * @param project The project.
 * @param slot The checkout, at the pull request's head with its base merged in.
 * @param paths The paths the pull request changes against its base.
 * @param pull The pull request.
 * @returns The state.
 */
function openedState(
  input: RunInput,
  project: ProjectFacts,
  slot: SlotFacts,
  paths: readonly string[],
  pull: z.infer<typeof ReviewedPull>,
): z.infer<typeof Opened> {
  const plan: Plan = {
    title: input.item.title.slice(0, 200) || `Pull request #${pull.number}`,
    type: 'improvement',
    paths: paths.slice(0, 200),
    tests: [],
    risk: 'medium',
    riskReason: 'A person wrote this change, so no plan of Edgar names its risk.',
    summary: `Review pull request ${pull.url} and fix what the review upholds, inside its own change.`,
  };
  const reason = 'A person asked Edgar to review their pull request.';
  const seen = { input, project, others: [], reason, replan: null };
  const frozen = freeze(input, project.configuration);
  const loops = { failures: [], rounds: [], asked: [], instructions: [], work: noWork };
  return { ...seen, plan, frozen, slot, ...loops, test: null, proof: 'not_a_bug', pull };
}

/**
 * Checks out a team member's pull request at its head with the base branch's head merged in, never a rebase, so the change reads against the base it will merge into; an outside author's pull request is never checked out.
 * @param ports The ports.
 * @param context The step's context.
 * @param input The run input, whose item is the pull request.
 * @param signal Stops the reads and the checkout.
 * @returns The state for the checks, the pull request that cannot be reviewed, or the failure.
 */
export async function checkedOut(
  ports: CardPorts,
  context: StepContext,
  input: RunInput,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Opened> | z.infer<typeof Unreviewable>, CallFailure>> {
  const team = teamOnly({ input });
  if (!team.ok) return team;
  const number = Number(pullNumber.exec(input.item.upstreamId)?.[1]);
  if (!Number.isInteger(number))
    return err(stop(problem(errors, 'error_flow_state_invalid', { step: 'slot' })));
  const project = await ports.project(context);
  if (!project.ok) return project;
  const { mount, repository, defaultBranch } = project.value;
  const forge = forgeOf(ports, mount);
  if (!forge.ok) return forge;
  const pull = await forge.value.pull(repository, number, signal);
  if (!pull.ok) return pull;
  const base = await forge.value.head(repository, defaultBranch, signal);
  if (!base.ok) return base;
  if (base.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: defaultBranch })));
  const commits = { head: pull.value.headSha, base: base.value };
  const merged = await ports.merge(context, repository, commits, signal);
  if (!merged.ok) return merged;
  const { conflicts } = merged.value;
  if (conflicts.length > 0) {
    const paths = conflicts.slice(0, 20).join(', ');
    return ok({ input, number, reason: `it conflicts with ${defaultBranch} in ${paths}` });
  }
  const slot = { path: merged.value.path, base: base.value };
  const tree = await ports.tree(slot, signal);
  if (!tree.ok) return tree;
  if (tree.value.changed.length === 0)
    return ok({ input, number, reason: `it changes no file against ${defaultBranch}` });
  const reviewed = { number, url: pull.value.url, branch: pull.value.head, head: commits.head };
  return ok(openedState(input, project.value, slot, tree.value.changed, reviewed));
}

/**
 * Starts the checks on a checked-out pull request; one that cannot be reviewed tells the pull request why and ends the run.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The checkout, or why there is none.
 * @returns The state for the checks, or the jump that ends the run.
 */
export async function started(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Opened> | z.infer<typeof Unreviewable>,
): Promise<Result<z.infer<typeof Proved> | Jump<'ended', z.infer<typeof Halt>>, CallFailure>> {
  if ('pull' in state) {
    const { pull: _pull, ...proved } = state;
    return ok(proved);
  }
  const found = problem(errors, 'error_pull_unreviewable', {
    number: state.number,
    reason: state.reason,
  });
  return ok(await halted(ports, context, state, `I did not review this: ${state.reason}.`, found));
}

/**
 * Goes on to the review once the checks pass; a check that fails tells the pull request and ends the run, since a review reads only a change that passes.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The verified or refused state.
 * @returns The state for the review, or the jump that ends the run.
 */
export async function passed(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<Result<z.infer<typeof Reviewable> | Jump<'ended', z.infer<typeof Halt>>, CallFailure>> {
  if (!('refusal' in state)) return ok(state);
  const failing = (state.verify?.checks ?? []).filter((check) => check.verdict !== 'passed');
  const checks = failing.map((check) => check.name).join(', ') || state.refusal.message;
  const found = problem(errors, 'error_verify_failed', { checks });
  const text = `I stopped the review, because these checks did not pass: ${checks}.`;
  return ok(await halted(ports, context, state, text, found));
}

/**
 * Decides after a review round as card.to-pr does, except that a clean round goes on to the push of the fixes instead of the verifier.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The state for the fixer, or a jump to the push or the park.
 */
export async function settled(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<
  Result<z.infer<typeof Reviewed> | Jump<'push' | 'park', z.infer<typeof Reviewed>>, CallFailure>
> {
  const next = await decided(ports, context, state);
  if (!next.ok) return next;
  const value = next.value;
  if (!(value instanceof Jump)) return ok(value);
  return ok(new Jump(value.goto === 'park' ? 'park' : 'push', value.output));
}

/**
 * Names where the fixes go: the pull request's own branch, onto the head the run checked out, as a merge commit with the base when that head does not hold it yet; the protected paths the pull request itself changes go through, since a person wrote them.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param signal Stops the read.
 * @returns The push target, or the failure.
 */
async function pushTarget(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed>,
  signal: AbortSignal,
): Promise<Result<PushTarget, CallFailure>> {
  const opened = await carried(ports, context, 'checked-out', Opened);
  if (!opened.ok) return opened;
  const { pull, plan } = opened.value;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const repository: RepositoryName = state.project.repository;
  const holds =
    forge.value.contains === undefined
      ? ok(false)
      : await forge.value.contains(repository, state.slot.base, pull.head, signal);
  if (!holds.ok) return holds;
  const merge = holds.value ? {} : { merge: state.slot.base };
  return ok({ ...state, branch: pull.branch, onto: pull.head, cleared: plan.paths, ...merge });
}

/**
 * Pushes the fixes of a team member's pull request to its own branch, once, after the credential scan; a review whose first round was clean has none, and pushes nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param signal Stops the calls.
 * @returns The same state, or the failure.
 */
export async function pushedFixes(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Reviewed>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewed>, CallFailure>> {
  if (state.rounds.length < 2) return ok(state);
  const target = await pushTarget(ports, context, state, signal);
  if (!target.ok) return target;
  const head = await pushed(ports, target.value, 'Fix what the review found', signal);
  return head.ok ? ok(state) : head;
}

/**
 * Looks up a push of the fixes whose answer was lost: the branch moved off the head the run checked out, or it did not.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the read.
 * @returns The state, absent, or the failure.
 */
export async function fixesFound(
  ports: CardPorts,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewed> | 'absent', CallFailure>> {
  const state = await carried(ports, context, context.step, Reviewed);
  if (!state.ok) return state;
  const target = await pushTarget(ports, context, state.value, signal);
  if (!target.ok) return target;
  const found = await pushFound(ports, target.value, signal);
  if (!found.ok) return found;
  return found.value === 'absent' ? ok('absent') : ok(state.value);
}

/**
 * Owes the review's word on the pull request, with the findings a person let ship, and queues the review_done notice with its link.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment and the notice join.
 * @param state The reviewed state.
 * @returns The same state, or the failure to read the pull request.
 */
export async function replied(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<Result<z.infer<typeof Reviewed>, CallFailure>> {
  const opened = await carried(ports, context, 'checked-out', Opened);
  if (!opened.ok) return opened;
  const fixes = state.rounds.length - 1;
  const open = state.rounds.at(-1)?.upheld ?? [];
  const said =
    fixes > 0
      ? `Reviewed it and pushed ${fixes} ${fixes === 1 ? 'fix' : 'fixes'}.`
      : `Reviewed it and ${open.length === 0 ? 'found nothing to fix' : 'pushed no fix'}.`;
  const lines = open.map((finding) => `- Still open: ${finding.path}: ${finding.summary}`);
  const write = {
    operationId: operationId(`${context.runId}:comment:reviewed`, 0),
    target: state.input.item.upstreamId,
    slot: commentSlot('reviewed', context.runId),
    desired: [said, ...lines].join('\n'),
    queuedAt: ports.now(),
  };
  await ports.owe(context, write, 'source');
  const { number, url } = opened.value.pull;
  const pull: NoticePull = {
    repository: state.project.repository,
    number,
    url,
    title: state.plan.title,
  };
  await ports.notify(context, reviewDone(state.input, pull, said), `review_done:${context.runId}`);
  return ok(state);
}
