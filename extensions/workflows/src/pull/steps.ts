import {
  err,
  ok,
  operationId,
  problem,
  protectedPaths,
  type CallFailure,
  type Forge,
  type NoticePull,
  type Problem,
  type PullRequest,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { decided } from '../card/loop';
import { freeze, type Plan } from '../card/plan';
import { forgeOf, pushed, pushFound, type PushTarget } from '../card/push';
import { teamOnly } from '../card/guards';
import { bounded, verified } from '../card/checks';
import { commentSlot, halted } from '../card/tracker';
import { carried } from '../shared/reply';
import { reviewDone } from '../shared/messages';
import { findingLine } from '../shared/prompts';
import type { CardPorts, MergeFacts, SlotFacts } from '../shared/ports';
import {
  commitId,
  conversationLimits,
  Halt,
  noWork,
  Proved,
  Refused,
  Reviewable,
  Reviewed,
  RunInput,
  stop,
  type ProjectFacts,
  type PullContext,
} from '../shared/state';

/** The pull request pr.review works on: its number, link, branch, the head it checked out, which a fix is pushed onto, and the sha256 of each protected path it changes as the checkout held it, null for a deleted one. */
const ReviewedPull = z.strictObject({
  number: z.int().min(1),
  url: z.string(),
  branch: z.string().min(1),
  head: commitId,
  written: z.record(z.string(), z.string().nullable()),
});

/** After the checkout of the pull request's head with its base merged in: card.to-pr's state before its checks, with the pull request. */
export const Opened = Proved.extend({ pull: ReviewedPull });

/** A pull request the run cannot review, with its number and why. */
export const Unreviewable = z.strictObject({
  input: RunInput,
  number: z.int().min(1),
  reason: z.string().min(1),
});

const pullId = /^(.+)#([1-9][0-9]{0,9})$/;

/**
 * Reads the pull request's number from the item's upstream id, refused unless the pull request is in the project's own repository, so a multi-repository mount never reviews one repository's pull request in another's checkout.
 * @param upstreamId The item's upstream id, as "owner/name#number".
 * @param repository The project's repository.
 * @returns The number, or the stop.
 */
function numberIn(upstreamId: string, repository: RepositoryName): Result<number, CallFailure> {
  const [, named, number] = pullId.exec(upstreamId) ?? [];
  if (named === undefined || number === undefined)
    return err(stop(problem(errors, 'error_flow_state_invalid', { step: 'slot' })));
  if (named.toLowerCase() !== repository.toLowerCase())
    return err(
      stop(problem(errors, 'error_pull_repository_mismatch', { target: upstreamId, repository })),
    );
  return ok(Number(number));
}

/** The paths a review always protects on top of the project's own: the forge's workflows and Edgar's own configuration, which a fixer never changes in a person's pull request. */
const reviewProtected = [
  '.github/**',
  '.edgar/**',
  'edgar.toml',
  '**/edgar.toml',
  'edgar.config.ts',
  '**/edgar.config.ts',
  'CODEOWNERS',
  '**/CODEOWNERS',
];

/**
 * Refuses a pull request whose head is not a branch of the project's repository, that the item's author did not open, or that goes into another branch than the project's default one, such as a promotion or a release branch; a forge that names none of them is refused too.
 * @param pull The pull request as the forge reports it.
 * @param project The project.
 * @param author The item author's stable id.
 * @returns Nothing, or the stop.
 */
function ownPull(
  pull: PullRequest,
  project: ProjectFacts,
  author: string,
): Result<void, CallFailure> {
  const { repository, defaultBranch } = project;
  const { number } = pull;
  const head = pull.headRepository ?? 'an unnamed repository';
  if (head.toLowerCase() !== repository.toLowerCase())
    return err(stop(problem(errors, 'error_pull_fork', { number, head, repository })));
  if (pull.author !== author)
    return err(stop(problem(errors, 'error_pull_author_mismatch', { number })));
  if (pull.base !== defaultBranch) {
    const into = pull.base ?? 'an unnamed branch';
    return err(
      stop(
        problem(errors, 'error_pull_base_not_default', {
          number,
          base: into,
          branch: defaultBranch,
        }),
      ),
    );
  }
  return ok(undefined);
}

/**
 * Refuses a pull request whose head branch the forge protects, so a fix is never pushed onto a long-lived branch; a forge that cannot tell is refused too.
 * @param forge The project's forge.
 * @param repository The project's repository.
 * @param pull The pull request as the forge reports it.
 * @param signal Stops the read.
 * @returns Nothing, or the stop or the failure to read the branch.
 */
async function openHead(
  forge: Forge,
  repository: RepositoryName,
  pull: PullRequest,
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  const facts = { number: pull.number, branch: pull.head };
  if (forge.branchProtected === undefined)
    return err(stop(problem(errors, 'error_pull_head_unchecked', facts)));
  const guarded = await forge.branchProtected(repository, pull.head, signal);
  if (!guarded.ok) return guarded;
  if (!guarded.value) return ok(undefined);
  return err(stop(problem(errors, 'error_pull_head_protected', facts)));
}

/**
 * Reads the sha256 of each protected path among the given ones, as the checkout holds it now, null for a deleted one.
 * @param ports The ports.
 * @param slot The checkout.
 * @param globs The project's protected globs.
 * @param paths The paths.
 * @returns Each protected path's digest, or the failure to read one.
 */
async function digests(
  ports: CardPorts,
  slot: SlotFacts,
  globs: readonly string[],
  paths: readonly string[],
): Promise<Result<Record<string, string | null>, CallFailure>> {
  const found: Record<string, string | null> = {};
  for (const path of protectedPaths(slot.path, globs, paths)) {
    const contents = await ports.read(slot, path);
    if (!contents.ok) return contents;
    found[path] =
      contents.value === null ? null : createHash('sha256').update(contents.value).digest('hex');
  }
  return ok(found);
}

/**
 * Builds card.to-pr's state before its checks from a person's pull request: its change stands in for the plan, so the checks, the review loop and the fixer read it as they read Edgar's own.
 * @param input The run input, whose item is the pull request.
 * @param project The project.
 * @param slot The checkout, at the pull request's head with its base merged in.
 * @param paths The paths the pull request changes against its base.
 * @param pull The pull request.
 * @param context What the review reads of the pull request besides its diff.
 * @returns The state.
 */
function openedState(
  input: RunInput,
  project: ProjectFacts,
  slot: SlotFacts,
  paths: readonly string[],
  pull: z.infer<typeof ReviewedPull>,
  context: PullContext,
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
  const loops = { failures: [], rounds: [], asked: [], instructions: [], work: noWork, context };
  return { ...seen, plan, frozen, slot, ...loops, test: null, proof: 'not_a_bug', pull };
}

/**
 * Reads what the review of a pull request needs besides its diff: the forge's checks on its head that did not pass, and its newest comments, each cut to its limit; a forge that cannot list comments gives none.
 * @param forge The project's forge.
 * @param repository The project's repository.
 * @param pull The pull request as the forge reports it.
 * @param signal Stops the reads.
 * @returns What the review reads, or the failure to read it.
 */
async function contextOf(
  forge: Forge,
  repository: RepositoryName,
  pull: PullRequest,
  signal: AbortSignal,
): Promise<Result<PullContext, CallFailure>> {
  const checks = await forge.checks(repository, pull.headSha, signal);
  if (!checks.ok) return checks;
  const comments =
    forge.comments === undefined
      ? ok([])
      : await forge.comments(repository, pull.number, new Date(0), signal);
  if (!comments.ok) return comments;
  const { comments: count, characters } = conversationLimits;
  const failing = checks.value.filter((check) => check.verdict !== 'passed').slice(0, 50);
  return ok({
    checks: failing.map(({ name, verdict }) => ({ name: name.slice(0, 200), verdict })),
    conversation: comments.value.slice(-count).map((comment) => comment.body.slice(0, characters)),
    failing: [],
  });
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
  const read = await ports.project(context);
  if (!read.ok) return read;
  const guarded = new Set([...read.value.protected, ...reviewProtected]);
  const project = { ...read.value, protected: [...guarded] };
  const { mount, repository, defaultBranch } = project;
  const number = numberIn(input.item.upstreamId, repository);
  if (!number.ok) return number;
  const forge = forgeOf(ports, mount);
  if (!forge.ok) return forge;
  const pull = await forge.value.pull(repository, number.value, signal);
  if (!pull.ok) return pull;
  const own = ownPull(pull.value, project, input.item.authorId);
  if (!own.ok) return own;
  const open = await openHead(forge.value, repository, pull.value, signal);
  if (!open.ok) return open;
  const facts = await contextOf(forge.value, repository, pull.value, signal);
  if (!facts.ok) return facts;
  const base = await forge.value.head(repository, defaultBranch, signal);
  if (!base.ok) return base;
  if (base.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: defaultBranch })));
  const commits = { head: pull.value.headSha, base: base.value };
  const merged = await ports.merge(context, repository, commits, signal);
  if (!merged.ok) return merged;
  const at = { ...merged.value, base: base.value };
  return opened(ports, input, project, at, { pull: pull.value, context: facts.value }, signal);
}

/**
 * Builds the state for the checks from the merged checkout, or says why the pull request cannot be reviewed: it conflicts with its base, or changes no file against it.
 * @param ports The ports.
 * @param input The run input.
 * @param project The project.
 * @param merged The merged checkout, with the base commit it merged.
 * @param read The pull request as the forge reports it, and what the review reads of it besides its diff.
 * @param signal Stops the reads.
 * @returns The state for the checks, the pull request that cannot be reviewed, or the failure.
 */
async function opened(
  ports: CardPorts,
  input: RunInput,
  project: ProjectFacts,
  merged: MergeFacts & { readonly base: string },
  read: { readonly pull: PullRequest; readonly context: PullContext },
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Opened> | z.infer<typeof Unreviewable>, CallFailure>> {
  const { pull } = read;
  const { number } = pull;
  const { defaultBranch } = project;
  if (merged.conflicts.length > 0) {
    const paths = merged.conflicts.slice(0, 20).join(', ');
    return ok({ input, number, reason: `it conflicts with ${defaultBranch} in ${paths}` });
  }
  const slot = { path: merged.path, base: merged.base };
  const tree = await ports.tree(slot, signal);
  if (!tree.ok) return tree;
  if (tree.value.changed.length === 0)
    return ok({ input, number, reason: `it changes no file against ${defaultBranch}` });
  const written = await digests(ports, slot, project.protected, tree.value.changed);
  if (!written.ok) return written;
  const reviewed = {
    number,
    url: pull.url,
    branch: pull.head,
    head: pull.headSha,
    written: written.value,
  };
  return ok(openedState(input, project, slot, tree.value.changed, reviewed, read.context));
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
 * Runs the project's checks as card.to-pr does, except that a check the pull request fails before any fix goes on to the review with the diff, listed for the reviewer, since the review reads the change as its author wrote it; the state then reads as passed, since no such check blocks the review. A check that could not start, and a check a fix made fail, still refuse, so no fix that breaks a check is pushed.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The proved or refused state.
 * @param signal Stops the checks and the read of the tree.
 * @returns The state for the review, the refusal, or the failure.
 */
export async function pullChecked(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Proved> | z.infer<typeof Refused>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewable> | z.infer<typeof Refused>, CallFailure>> {
  const ran = await verified(ports, context, state, signal);
  if (!ran.ok || 'refusal' in state || !('refusal' in ran.value)) return ran;
  const { refusal, verify } = ran.value;
  if (refusal.code !== 'error_verify_failed' || verify === undefined) return ran;
  const failing = verify.checks.filter((check) => check.verdict !== 'passed');
  const names = failing.map((check) => check.name);
  const { checks = [], conversation = [], failing: before = [] } = state.context ?? {};
  const fixed = state.rounds.length > 0;
  if (fixed && names.some((name) => !before.includes(name))) return ran;
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  return ok({
    ...state,
    context: { checks, conversation, failing: fixed ? before : names },
    verify: { verdict: 'passed', checks: verify.checks },
    diff: bounded(tree.value.text),
  });
}

/**
 * Goes on to the review once the checks let it; a check that could not start, or that a fix made fail, tells the pull request and ends the run, and nothing is pushed.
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
  const { refusal } = state;
  if (refusal.code === 'error_check_command_missing') {
    const { kind, fix } = errors.error_check_command_missing;
    const found: Problem = {
      code: 'error_check_command_missing',
      kind,
      message: refusal.message,
      fix,
    };
    return ok(await halted(ports, context, state, `I stopped: ${refusal.message} ${fix}`, found));
  }
  const failing = (state.verify?.checks ?? []).filter((check) => check.verdict !== 'passed');
  const checks = failing.map((check) => check.name).join(', ') || refusal.message;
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
 * Names where the fixes go: the pull request's own branch, never the default branch, onto the head the run checked out, as a merge commit with the base when that head does not hold it yet; the protected paths the pull request itself changes go through only while the fixer left them as the checkout held them, since a person wrote them.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param signal Stops the reads.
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
  const { pull } = opened.value;
  if (pull.branch === state.project.defaultBranch)
    return err(
      stop(
        problem(errors, 'error_pull_default_branch', { number: pull.number, branch: pull.branch }),
      ),
    );
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const repository: RepositoryName = state.project.repository;
  const holds =
    forge.value.contains === undefined
      ? ok(false)
      : await forge.value.contains(repository, state.slot.base, pull.head, signal);
  if (!holds.ok) return holds;
  const now = await digests(ports, state.slot, state.project.protected, Object.keys(pull.written));
  if (!now.ok) return now;
  const cleared = Object.keys(pull.written).filter(
    (path) => now.value[path] === pull.written[path],
  );
  const merge = holds.value ? {} : { merge: state.slot.base };
  return ok({ ...state, branch: pull.branch, onto: pull.head, cleared, ...merge });
}

/**
 * The trailer that names the run on the commit of its fixes, so a lost answer to the push can be told from someone else's push.
 * @param runId The run.
 * @returns The trailer line.
 */
function runTrailer(runId: string): string {
  return `Edgar-Run: ${runId}`;
}

/**
 * Pushes the fixes of a team member's pull request to its own branch, once, after the credential scan, with a trailer naming the run; a review whose first round was clean has none, and pushes nothing.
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
  const message = `Fix what the review found\n\n${runTrailer(context.runId)}`;
  const head = await pushed(ports, target.value, message, signal);
  return head.ok ? ok(state) : head;
}

/**
 * Looks up a push of the fixes whose answer was lost: the branch still at the head the run checked out had none, and a branch at a commit on that head that names the run in its trailer had this run's; any other commit, or a forge that cannot read one, is someone else's push and a conflict.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the reads.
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
  if (found.value === 'absent') return ok('absent');
  const { project } = state.value;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const at = found.value.head;
  const moved = err(
    stop(problem(errors, 'error_pull_branch_moved', { branch: target.value.branch, head: at })),
  );
  if (forge.value.commitOf === undefined) return moved;
  const commit = await forge.value.commitOf(project.repository, at, signal);
  if (!commit.ok) return commit;
  const ours =
    commit.value.parents[0] === target.value.onto &&
    commit.value.message.split('\n').includes(runTrailer(context.runId));
  return ours ? ok(state.value) : moved;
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
  const lines = open.map((finding) => `- Still open: ${findingLine(finding)}`);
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
