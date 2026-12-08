import {
  err,
  ok,
  operationId,
  problem,
  protectedPaths,
  type CallFailure,
  type FeedComment,
  type Forge,
  type NoteReplies,
  type NoticePull,
  type Problem,
  type PullRequest,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import { Cancel, Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { errors } from '../error';
import { freeze, type Plan } from '../card/plan';
import {
  emptyChange,
  forgeOf,
  pushed,
  pushFound,
  type Pushed,
  type PushTarget,
} from '../card/push';
import { bounded, verified, type DependencyLines } from '../card/checks';
import { Announcement } from '../card/announce';
import { comment, halted, moved } from '../card/tracker';
import { FixAnswer } from '../card/loop';
import { unjudged } from '../card/revet';
import { evidenceLines } from '../card/body';
import { collectSeconds } from '../card/catalog';
import { takenAgain, unread } from '../card/collect';
import { heldOf } from '../card/claim';
import { carried, reread, type Reply } from '../shared/reply';
import { performedText, plain, reviewDone } from '../shared/messages';
import type { CardPorts, MergeFacts, SlotFacts, TreeFacts, WriterClaim } from '../shared/ports';
import {
  conversationLimits,
  noWork,
  stop,
  type EvidenceEntry,
  type Halt,
  type ProjectFacts,
  type Proved,
  type PullContext,
  type Refused,
  type Reviewable,
  type RunInput,
} from '../shared/state';
import {
  appliedText,
  askIds,
  catchesUp,
  doneText,
  givenUp,
  listed,
  movedText,
  openIds,
  unreadText,
} from './answers';
import { summarized } from './review';
import {
  Opened,
  Posted,
  writerWaitLimit,
  writerWaitSeconds,
  type ReviewedPull,
  type Unreviewable,
} from './state';

const pullId = /^(.+)#([1-9][0-9]{0,9})$/;

/**
 * Reads the pull request's number from the item's upstream id, refused unless the pull request is in the project's own repository, so a multi-repository mount never reviews one repository's pull request in another's checkout.
 * @param upstreamId The item's upstream id, as "owner/name#number".
 * @param repository The project's repository.
 * @returns The number, or the stop.
 */
export function numberIn(
  upstreamId: string,
  repository: RepositoryName,
): Result<number, CallFailure> {
  const [, named, number] = pullId.exec(upstreamId) ?? [];
  if (named === undefined || number === undefined)
    return err(stop(problem(errors, 'error_flow_state_invalid')));
  if (named.toLowerCase() !== repository.toLowerCase())
    return err(
      stop(problem(errors, 'error_pull_repository_mismatch', { target: upstreamId, repository })),
    );
  return ok(Number(number));
}

/** The paths a review always protects on top of the project's own and the forge's configuration: Edgar's own configuration, which a fixer never changes in a person's pull request. */
const reviewProtected = [
  '.edgar/**',
  'edgar.toml',
  '**/edgar.toml',
  'edgar.config.ts',
  '**/edgar.config.ts',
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
  const seen = {
    input,
    project,
    others: [],
    recent: [],
    open: [],
    movable: [],
    reason,
    replan: null,
  };
  const frozen = freeze(input, project.configuration);
  const loops = { failures: [], rounds: [], asked: [], instructions: [], work: noWork, context };
  return { ...seen, plan, frozen, slot, ...loops, test: null, proof: 'not_a_bug', pull };
}

/** How many days back the review first reads a pull request's comments, widest last, before it reads them all. */
const commentDays: readonly number[] = [1, 7, 30];

/**
 * Reads a pull request's newest comments: the comments since a day ago, a week ago, then a month ago, the first that holds as many as the review reads, else all of them, since a forge lists the oldest first and only a page at a time; a forge that cannot list comments gives none.
 * shortcut: a window with more than a page of comments of one kind reads that window's oldest page; read the forge's last page if a pull request is ever that busy.
 * @param forge The project's forge.
 * @param repository The project's repository.
 * @param number The pull request's number.
 * @param now The time the windows end at.
 * @param signal Stops the reads.
 * @returns The comments, oldest first, or the failure to read them.
 */
async function newestComments(
  forge: Forge,
  repository: RepositoryName,
  number: number,
  now: Date,
  signal: AbortSignal,
): Promise<Result<readonly FeedComment[], CallFailure>> {
  const read = forge.comments;
  if (read === undefined) return ok([]);
  for (const days of commentDays) {
    const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const found = await read(repository, number, since, signal);
    if (!found.ok || found.value.length >= conversationLimits.comments) return found;
  }
  return read(repository, number, new Date(0), signal);
}

/**
 * Reads what the review of a pull request needs besides its diff: the forge's checks on its head that did not pass, and its newest comments, each cut to its limit; a forge that cannot list comments gives none.
 * @param forge The project's forge.
 * @param repository The project's repository.
 * @param pull The pull request as the forge reports it.
 * @param now The time the newest comments are read back from.
 * @param signal Stops the reads.
 * @returns What the review reads, or the failure to read it.
 */
async function contextOf(
  forge: Forge,
  repository: RepositoryName,
  pull: PullRequest,
  now: Date,
  signal: AbortSignal,
): Promise<Result<PullContext, CallFailure>> {
  const checks = await forge.checks(repository, pull.headSha, signal);
  if (!checks.ok) return checks;
  const comments = await newestComments(forge, repository, pull.number, now, signal);
  if (!comments.ok) return comments;
  const { comments: count, characters } = conversationLimits;
  const failing = checks.value
    .filter((check) => check.verdict !== 'passed' && check.verdict !== 'skipped')
    .slice(0, 50);
  return ok({
    checks: failing.map(({ name, verdict }) => ({ name: name.slice(0, 200), verdict })),
    conversation: comments.value.slice(-count).map((comment) => comment.body.slice(0, characters)),
    failing: [],
  });
}

/** Why a pull request whose author is outside the team is not reviewed, and how a team makes its author a member. */
const outsideReason =
  "its author is not on the team, so I do not check out its code; an Admin can add the author's account id on this forge to their grant in [access], and then a new push or a new comment that asks for a review starts one";

/**
 * Checks out a team member's pull request at its head with the base branch's head merged in, never a rebase, so the change reads against the base it will merge into; an outside author's pull request is never checked out, and the run says why on it.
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
  const read = await ports.project(context);
  if (!read.ok) return read;
  const forge = forgeOf(ports, read.value.mount);
  if (!forge.ok) return forge;
  const owned = forge.value.configuration ?? [];
  const guarded = new Set([...read.value.protected, ...reviewProtected, ...owned]);
  const project = { ...read.value, protected: [...guarded] };
  const { repository } = project;
  const number = numberIn(input.item.upstreamId, repository);
  if (!number.ok) return number;
  if (input.trust !== 'team') return ok({ input, number: number.value, reason: outsideReason });
  const pull = await forge.value.pull(repository, number.value, signal);
  if (!pull.ok) return pull;
  return mergedAt(ports, context, { input, project }, pull.value, signal);
}

/**
 * Checks out a pull request the run may push to at its head, with the base branch's head merged in: one of the run's author, from an unprotected branch of the project's own repository into its default branch.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The run input and the project, with every path it protects.
 * @param pull The pull request as the forge reports it.
 * @param signal Stops the reads and the checkout.
 * @returns The state for the checks, the pull request that cannot be reviewed, or the failure.
 */
async function mergedAt(
  ports: CardPorts,
  context: StepContext,
  state: { readonly input: RunInput; readonly project: ProjectFacts },
  pull: PullRequest,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Opened> | z.infer<typeof Unreviewable>, CallFailure>> {
  const { input, project } = state;
  const { repository, defaultBranch } = project;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const own = ownPull(pull, project, input.item.authorId);
  if (!own.ok) return own;
  const open = await openHead(forge.value, repository, pull, signal);
  if (!open.ok) return open;
  const facts = await contextOf(forge.value, repository, pull, ports.now(), signal);
  if (!facts.ok) return facts;
  const base = await forge.value.head(repository, defaultBranch, signal);
  if (!base.ok) return base;
  if (base.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: defaultBranch })));
  const commits = { head: pull.headSha, base: base.value };
  const merged = await ports.merge(context, repository, commits, signal);
  if (!merged.ok) return merged;
  const at = { ...merged.value, base: base.value };
  return opened(ports, input, project, at, { pull, context: facts.value }, signal);
}

/**
 * Reads why a checkout was refused, when the workflow itself refused it for good, such as a pull request whose head branch is protected now.
 * @param failure The failure.
 * @returns The refusal's sentence, or undefined for any other failure.
 */
function refusalOf(failure: CallFailure): string | undefined {
  const known = 'code' in failure && Object.keys(errors).some((code) => code === failure.code);
  return known && 'message' in failure && typeof failure.message === 'string'
    ? failure.message.replace(/\.$/, '')
    : undefined;
}

/**
 * Catches up with a branch someone else pushed to: checks out the pull request at its new head with the base branch's head merged in, over whatever the checkout held, under the same conditions and protected paths as the first checkout. A pull request that is no longer open, or that the first checkout would refuse now, says why.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state.
 * @param signal Stops the reads and the checkout.
 * @returns The state for the checks, why the run cannot catch up, or the failure.
 */
export async function caughtUp(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Opened> | z.infer<typeof Unreviewable>, CallFailure>> {
  const { input, project } = state;
  const { number } = state.pull;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const pull = await forge.value.pull(project.repository, number, signal);
  if (!pull.ok) return pull;
  if (pull.value.state !== 'open')
    return ok({ input, number, reason: `the pull request is ${pull.value.state}` });
  const at = await mergedAt(ports, context, { input, project }, pull.value, signal);
  if (at.ok) return at;
  const reason = refusalOf(at.error);
  return reason === undefined ? at : ok({ input, number, reason });
}

/**
 * Starts the checks on the head the run caught up with, as the baseline of the fix; a run that could not catch up gives up the fix and says why.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The checkout, or why there is none.
 * @returns The jump to the checks, or to the post or the end, or the failure.
 */
export async function restarted(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Opened> | z.infer<typeof Unreviewable>,
): Promise<
  Result<
    Jump<'verify' | 'retake' | 'ended', z.infer<typeof Proved> | Posted | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  if ('pull' in state) {
    const { pull: _pull, context: read, ...proved } = state;
    const { checks = [], conversation = [], failing = [] } = read ?? {};
    const baseline = { checks, conversation, failing, baseline: '' };
    return ok(new Jump('verify', { ...proved, context: baseline }));
  }
  const stored = await carried(ports, context, 'catch-up', Posted);
  if (!stored.ok) return stored;
  const { pull, review } = stored.value;
  const read = (review.reviewed ?? pull.head).slice(0, 7);
  const ids = listed(review.chosen ?? []);
  const { reason } = state;
  const text = `The branch moved since my review of ${read}, and I could not apply ${ids} to its new head: ${plain(reason)}. I pushed nothing.`;
  return ok(await givenUp(ports, context, stored.value, { step: 'catch-up', reason, text }));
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
    changed: [...tree.value.changed],
  };
  return ok(openedState(input, project, slot, tree.value.changed, reviewed, read.context));
}

/**
 * Starts the checks on a checked-out pull request and moves its card to working, handing it to no one, since the card may be the author's own; one that cannot be reviewed tells the pull request why and ends the run.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment and the move join.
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
    await moved(ports, context, proved, 'working');
    return ok(proved);
  }
  const found = problem(errors, 'error_pull_unreviewable', {
    number: state.number,
    reason: state.reason,
  });
  return ok(
    await halted(ports, context, state, `I did not review this: ${state.reason}.`, found, 'source'),
  );
}

/**
 * Runs the project's checks on the checkout, and once they ran on a head the run caught up with, reads the tree's fingerprint there, which the fix's push compares with.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The proved or refused state.
 * @param signal Stops the checks and the reads of the tree.
 * @returns The state for the review or the fix, the refusal, or the failure.
 */
export async function pullChecked(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Proved> | z.infer<typeof Refused>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewable> | z.infer<typeof Refused>, CallFailure>> {
  const ran = await pullVerified(ports, context, state, signal);
  if (!ran.ok || 'refusal' in ran.value || ran.value.context?.baseline === undefined) return ran;
  const tree = await ports.tree(ran.value.slot, signal);
  if (!tree.ok) return tree;
  const { fingerprint } = tree.value;
  const baseline = fingerprint.kind === 'computed' ? fingerprint.value : '';
  return ok({ ...ran.value, context: { ...ran.value.context, baseline } });
}

/**
 * Names the head the last fix started from, so the dependency check judges only the lines the fix added: the newest commit Edgar pushed, else the head the run checked out.
 * @param ports The ports.
 * @param context The step's context.
 * @returns The lines to judge, or the failure to read the fix's state.
 */
async function fixedFrom(
  ports: CardPorts,
  context: StepContext,
): Promise<Result<DependencyLines, CallFailure>> {
  const stored = await carried(ports, context, 'fix', Posted);
  if (!stored.ok) return stored;
  const { pull, review } = stored.value;
  return ok({ since: review.pushed ?? pull.head });
}

/**
 * Runs the project's checks as card.to-pr does, except that a check the pull request fails before any fix, also one that fails on the base commit too, goes on to the review with the diff, listed for the reviewer, since the review reads the change as its author wrote it; the state keeps the verdict failed, so nothing reads it as proof, though no such check blocks the review. A check that could not start, and a check a fix made fail, still refuse, so no fix that breaks a check is pushed. The dependency check judges none of the pull request's own lines, only those a fix added.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The proved or refused state.
 * @param signal Stops the checks and the read of the tree.
 * @returns The state for the review, the refusal, or the failure.
 */
async function pullVerified(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Proved> | z.infer<typeof Refused>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Reviewable> | z.infer<typeof Refused>, CallFailure>> {
  const fixed = state.rounds.length > 0;
  const lines = fixed ? await fixedFrom(ports, context) : ok('none' as const);
  if (!lines.ok) return lines;
  const ran = await verified(ports, context, state, signal, lines.value);
  if (!ran.ok || 'refusal' in state || !('refusal' in ran.value)) return ran;
  const { refusal, verify } = ran.value;
  const failed =
    refusal.code === 'error_verify_failed' || refusal.code === 'error_checks_environment';
  if (!failed || verify === undefined) return ran;
  const failing = verify.checks.filter((check) => check.verdict !== 'passed');
  const names = failing.map((check) => check.name);
  const { checks = [], conversation = [], failing: before = [], ...rest } = state.context ?? {};
  if (fixed && names.some((name) => !before.includes(name))) return ran;
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  return ok({
    ...state,
    context: { ...rest, checks, conversation, failing: fixed ? before : names },
    verify: { verdict: 'failed', checks: verify.checks },
    diff: bounded(tree.value.text),
  });
}

/**
 * Names a refusal no change to the pull request fixes: a program a check runs that is missing, a check environment the run could not get, such as a stack slot another run holds, or checks that fail on the base commit too; none reads as a failing check.
 * @param refusal The refusal.
 * @returns The problem the run ends with, or undefined when the checks ran.
 */
function unrunChecks(refusal: {
  readonly code: string;
  readonly message: string;
}): Problem | undefined {
  const { message } = refusal;
  if (refusal.code === 'error_check_command_missing') {
    const { kind, fix } = errors.error_check_command_missing;
    return { code: refusal.code, kind, message, fix };
  }
  if (
    refusal.code !== 'error_slot_environment_failed' &&
    refusal.code !== 'error_checks_environment'
  )
    return undefined;
  const fix =
    'Ask me for the review again once the environment the checks run in is free or fixed.';
  return { code: refusal.code, kind: 'unavailable', message, fix };
}

/** The refusal of a fix that asks for a dependency version no registry has. */
const unresolvedCode = 'error_dependency_unresolved';

/**
 * Names why a fix made before the review was posted is not pushed: the checks could not run after it, it asks for a dependency version no registry has, or the checks failed after it.
 * @param state The refused state after the fix.
 * @param ids The findings the fix was for.
 * @returns The sentence the review says it with.
 */
function unpushedText(state: z.infer<typeof Refused>, ids: readonly string[]): string {
  const { refusal } = state;
  if (unrunChecks(refusal) !== undefined)
    return `I fixed ${listed(ids)}, but I could not run the checks after the fix, so I pushed nothing: ${refusal.message}`;
  if (refusal.code === unresolvedCode)
    return `I fixed ${listed(ids)}, but I pushed nothing. ${refusal.message}`;
  const failing = (state.verify?.checks ?? []).filter((check) => check.verdict !== 'passed');
  const checks = failing.map((check) => check.name).join(', ') || refusal.message;
  return `I fixed ${listed(ids)}, but these checks did not pass after the fix, so I pushed nothing: ${checks}.`;
}

/**
 * Goes on to the review once the checks let it, to the fix once they ran on a head the run caught up with, or, after a fix, to the push with the checks it ran; a check that could not start, or that the fix made fail, pushes nothing: a review not posted yet goes on to be posted saying so, and otherwise the pull request is told and the run ends.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The verified or refused state.
 * @returns The state for the review, the jump to the fix, the push or the post with the posted review, or the jump that ends the run.
 */
export async function passed(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<
  Result<
    | z.infer<typeof Reviewable>
    | Jump<'ended' | 'fix' | 'writer' | 'retake', z.infer<typeof Halt> | Posted>,
    CallFailure
  >
> {
  if (state.context?.baseline !== undefined) return refixed(ports, context, state);
  if (state.rounds.length === 0)
    return 'refusal' in state ? refusedChecks(ports, context, state) : ok(state);
  const posted = await carried(ports, context, 'fix', Posted);
  if (!posted.ok) return posted;
  if (!('refusal' in state))
    return ok(new Jump('writer', { ...posted.value, verify: state.verify }));
  const { review } = posted.value;
  if (review.id !== undefined)
    return refusedChecks(ports, context, state, unreadText(posted.value));
  const stopped = unpushedText(state, review.chosen ?? []).slice(0, 1000);
  return ok(new Jump('retake', { ...posted.value, review: { ...review, stopped } }));
}

/**
 * Goes on to the fix of the same findings on the head the run caught up with, keeping the review, its evidence and the person's words, with the new checkout, the checks that ran there and the tree they left as what the fix is judged against. When the checks could not run there, a review not posted yet goes on to be posted saying so, and otherwise the pull request is told and the run ends.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The verified or refused state of the new head.
 * @returns The jump to the fix, the post or the end, or the failure.
 */
async function refixed(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<Result<Jump<'ended' | 'fix' | 'retake', z.infer<typeof Halt> | Posted>, CallFailure>> {
  const stored = await carried(ports, context, 'catch-up', Posted);
  if (!stored.ok) return stored;
  const {
    moved: _moved,
    tree: _tree,
    pushed: _pushed,
    held: _held,
    ...review
  } = stored.value.review;
  if ('refusal' in state) {
    if (review.id !== undefined)
      return refusedChecks(ports, context, state, unreadText(stored.value));
    const said = `I could not run the checks on the newer commits, so I fixed nothing: ${state.refusal.message}`;
    const stopped = said.slice(0, 1000);
    return ok(new Jump('retake', { ...stored.value, review: { ...review, stopped } }));
  }
  const opened = await carried(ports, context, 'caught-up', Opened);
  if (!opened.ok) return opened;
  const { baseline = '', ...read } = state.context ?? { checks: [], conversation: [], failing: [] };
  const { rounds, asked, instructions, pull, evidence } = stored.value;
  const shown = evidence === undefined ? {} : { evidence };
  const reviewed = review.reviewed ?? pull.head;
  const catchUps = (review.catchUps ?? 0) + 1;
  const tree = baseline === '' ? {} : { tree: baseline };
  return ok(
    new Jump('fix', {
      ...state,
      context: read,
      rounds,
      asked,
      instructions,
      pull: opened.value.pull,
      ...shown,
      review: { ...review, ...tree, reviewed, catchUps },
    }),
  );
}

/**
 * Tells the pull request that a check could not start, that the review or the fix made it fail, or that the fix asks for a dependency version no registry has, and ends the run; nothing is pushed.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The refused state.
 * @param more The sentences the comment ends with.
 * @returns The jump that ends the run.
 */
async function refusedChecks(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Refused>,
  more: readonly string[] = [],
): Promise<Result<Jump<'ended', z.infer<typeof Halt>>, CallFailure>> {
  const fixed = state.rounds.length > 0;
  const { refusal } = state;
  const unrun = unrunChecks(refusal);
  if (unrun !== undefined) {
    const text = `I could not run the checks, so I stopped the review: ${refusal.message} ${unrun.fix}`;
    return ok(await halted(ports, context, state, [text, ...more].join(' '), unrun, 'source'));
  }
  if (refusal.code === unresolvedCode) {
    const { kind, fix } = errors.error_dependency_unresolved;
    const found: Problem = { code: unresolvedCode, kind, message: refusal.message, fix };
    const text = `I made the changes, but I pushed nothing. ${refusal.message}`;
    return ok(await halted(ports, context, state, [text, ...more].join(' '), found, 'source'));
  }
  const failing = (state.verify?.checks ?? []).filter((check) => check.verdict !== 'passed');
  const checks = failing.map((check) => check.name).join(', ') || refusal.message;
  const found = problem(errors, 'error_verify_failed', { checks });
  const text = fixed
    ? `I made the changes, but these checks did not pass after them: ${checks}. I pushed nothing.`
    : `I stopped the review, because these checks did not pass: ${checks}.`;
  return ok(await halted(ports, context, state, [text, ...more].join(' '), found, 'source'));
}

/**
 * Reads the fixer's reply: a change goes back to the checks before any push, which read neither the review nor its evidence, kept in the fix step's state; a refusal pushes nothing, and a review not posted yet goes on to be posted saying why, while otherwise the pull request is told why and the run ends declined.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param reply The fixer's reply.
 * @returns The jump to the checks, back to the fixer for a reply that does not match, or to the end, or the failure.
 */
export async function applied(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    Jump<
      'verify' | 'fix' | 'ended' | 'retake',
      z.infer<typeof Proved> | Posted | z.infer<typeof Halt>
    >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'fix', Posted);
  if (!stored.ok) return stored;
  const read = reread('fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said && state.review.id === undefined) {
    const refused = `I did not fix ${listed(state.review.chosen ?? [])}: ${plain(said.refusal)} I pushed nothing.`;
    const stopped = refused.slice(0, 1000);
    return ok(new Jump('retake', { ...state, review: { ...state.review, stopped } }));
  }
  if ('refusal' in said) {
    const found = problem(errors, 'error_flow_declined', { reason: said.refusal });
    const why = `I did not apply them: ${plain(said.refusal)} I pushed nothing.`;
    const text = [why, ...unreadText(state)].join(' ');
    return ok(await halted(ports, context, state, text, found, 'source'));
  }
  const { verify: _verify, pull: _pull, diff: _diff, review: _review, ...rest } = state;
  const { evidence: _evidence, retook: _retook, reviewLevel: _level, ...proved } = rest;
  return ok(new Jump('verify', proved));
}

/**
 * Names where the fixes go: the pull request's own branch, never the default branch, onto the newest commit Edgar pushed to it, else the newest head the run checked out, as a merge commit with the base when that commit does not hold it yet, with the paths that commit changes against the base, so a file the fixer put back or removed goes too; the protected paths the pull request itself changes go through only while the fixer left them as the checkout held them, since a person wrote them.
 * @param ports The ports.
 * @param state The posted state.
 * @param signal Stops the reads.
 * @returns The push target, or the failure.
 */
async function pushTarget(
  ports: CardPorts,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<PushTarget, CallFailure>> {
  const { pull } = state;
  if (pull.branch === state.project.defaultBranch)
    return err(
      stop(
        problem(errors, 'error_pull_default_branch', { number: pull.number, branch: pull.branch }),
      ),
    );
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const repository: RepositoryName = state.project.repository;
  const onto = state.review.pushed ?? pull.head;
  const holds =
    forge.value.contains === undefined
      ? ok(false)
      : await forge.value.contains(repository, state.slot.base, onto, signal);
  if (!holds.ok) return holds;
  const now = await digests(ports, state.slot, state.project.protected, Object.keys(pull.written));
  if (!now.ok) return now;
  const cleared = Object.keys(pull.written).filter(
    (path) => now.value[path] === pull.written[path],
  );
  const merge = holds.value ? {} : { merge: state.slot.base };
  const held = state.review.held ?? pull.changed;
  const kept = { globs: state.project.protected, cleared };
  return ok({ ...state, branch: pull.branch, onto, kept, ...merge, held });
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
 * Keeps what a fix round applied: each chosen finding with the commit Edgar pushed, none when nothing changed, the paths the branch changes after that push, which the next round's push sends too, and the tree's fingerprint now, which the next round's push compares with.
 * @param state The posted state.
 * @param push The commit pushed and the paths the branch changes now, absent when nothing changed.
 * @param fingerprint The tree's fingerprint now.
 * @returns The state with the round kept.
 */
function landed(
  state: Posted,
  push: Pushed | undefined,
  fingerprint: TreeFacts['fingerprint'],
): Posted {
  const { tree: _tree, ...review } = state.review;
  const at = push === undefined ? {} : { commit: push.head };
  const chosen = (review.chosen ?? []).map((id) => ({ id, ...at }));
  const done = [...(review.done ?? []), ...chosen];
  const tree = fingerprint.kind === 'computed' ? { tree: fingerprint.value } : {};
  const pushed = push === undefined ? {} : { pushed: push.head, held: [...push.held] };
  return { ...state, review: { ...review, ...pushed, ...tree, done } };
}

/**
 * Pushes what the fixer changed for the author's choice to the pull request's own branch, once, after the credential scan, with a trailer naming the run; a tree the fixer left as the review read it, as Edgar's last push left it, or as the run caught up with it, pushes nothing, and so does one that would leave the pull request with no change at all.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state.
 * @param signal Stops the calls.
 * @returns The state with the round's findings kept and the pushed commit, with none when nothing changed, the state marked moved when the forge refused the push because the branch moved, or the failure.
 */
export async function pushedFixes(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<Posted, CallFailure>> {
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  const reviewed =
    state.review.reviewed === undefined ? state.rounds.at(-1)?.fingerprint : undefined;
  const read = state.review.tree ?? (reviewed?.kind === 'computed' ? reviewed.value : undefined);
  const now = tree.value.fingerprint;
  if (now.kind === 'computed' && read === now.value) return ok(landed(state, undefined, now));
  const target = await pushTarget(ports, state, signal);
  if (!target.ok) return target;
  const ids = (state.review.chosen ?? []).join(' ');
  const message = `Apply the review suggestions ${ids}\n\n${runTrailer(context.runId)}`;
  const head = await pushed(ports, target.value, message, signal);
  if (head.ok) return ok(landed(state, head.value, now));
  if (emptyChange(head.error)) return ok(landed(state, undefined, now));
  if (head.error.kind === 'conflict')
    return ok({ ...state, review: { ...state.review, moved: true } });
  return head;
}

/** What kept a review's push off a pull request's branch for as long as it waits, as the pull request hears it and as the run ends with it. */
const keptOff = {
  opener: 'the run that opened this pull request kept working on it',
  revision: 'a revision of this pull request kept pushing to it',
  review: 'another review of this pull request kept pushing to it',
} satisfies Record<Exclude<WriterClaim, 'free' | 'claimed'>, string>;

/**
 * Claims the pull request's branch before the push, so only one run writes to it: a person's pull request is free, and one Edgar opened is the review's only while the run that opened it rests with no revision or other review of it under way; while one keeps the push off, the review waits five minutes at a time, an hour at most, recording on the wait for the run page the pull request, what keeps the push off and when it tries again, and then gives the fixes up, naming what kept them off.
 * @param ports The ports.
 * @param context The step's context, whose transaction the claim joins.
 * @param state The posted state, about to push.
 * @returns The jump to the push, to the wait, or the give-up's jump.
 */
export async function writable(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
): Promise<
  Result<
    Jump<'push' | 'writer-wait' | 'retake' | 'ended', Posted | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const claim = await ports.claimWriter(context, state.pull.url);
  const { waits: _waits, ...review } = state.review;
  if (claim === 'free' || claim === 'claimed') return ok(new Jump('push', { ...state, review }));
  const waits = (state.review.waits ?? 0) + 1;
  const holder = { title: state.input.item.title, link: state.pull.url, why: claim };
  const holding = heldOf(ports, writerWaitSeconds, [holder]);
  if (waits <= writerWaitLimit)
    return ok(new Jump('writer-wait', { ...state, review: { ...review, waits }, holding }));
  const text = `I did not push my fixes: ${keptOff[claim]} for an hour. Ask me again once it settles, and I will apply them.`;
  const why = { step: 'push', reason: `${keptOff[claim]} for an hour`, text };
  return ok(await givenUp(ports, context, { ...state, review }, why));
}

/**
 * Tries the claim again after a wait, from the state the wait kept, less what the wait waited for.
 * @param ports The ports.
 * @param context The step's context, whose transaction the claim joins.
 * @returns The jump to the push, to the wait, or the give-up's jump, or the failure.
 */
export async function writableAgain(
  ports: CardPorts,
  context: LocalContext,
): Promise<
  Result<
    Jump<'push' | 'writer-wait' | 'retake' | 'ended', Posted | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'writer-wait', Posted);
  if (!state.ok) return state;
  const { holding: _holding, ...rest } = state.value;
  return writable(ports, context, rest);
}

/**
 * Releases the claim on the pull request's branch, whatever the push did, so the branch is free while the review waits on a person, and hands the fixes pushed to the run that opened it, found by the pull request, held, since no verifier judged them, with no check of Edgar's run on them, so it waits for CI on the new head and decides afresh whether the pull request is ready; a pull request no run opened, such as a person's, hears nothing, and a round that pushed nothing hands nothing over.
 * @param ports The ports.
 * @param context The step's context, whose transaction the hand-over joins.
 * @param state The posted state after the push.
 * @returns The same state.
 */
export async function handedFixes(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
): Promise<Result<Posted, CallFailure>> {
  const { pull, review } = state;
  await ports.releaseWriter(context);
  if (review.pushed === undefined) return ok(state);
  const { number, url } = pull;
  await ports.handOver(context, {
    repository: state.project.repository,
    number,
    state: 'pushed',
    url,
    head: review.pushed,
    vetting: unjudged,
  });
  return ok(state);
}

/**
 * Takes the evidence, such as screenshots, of the fixes the review pushed, once per pushed commit, so what it posts shows that commit, or, for a review that fixed first and pushed nothing, of the head it read, unless its checkout holds a fix it did not push, which it says instead. A pull request a run of a card holds takes none, since that run shows its own; one whose holder cannot be read says why.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state after the push.
 * @param signal Stops the providers.
 * @returns The state with each provider's new entry and the commit they show, or the state as it was.
 */
export async function reviewRetaken(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<Posted, CallFailure>> {
  const { pushed, id } = state.review;
  const unposted = id === undefined && state.evidence === undefined;
  const head = pushed ?? (unposted ? state.pull.head : undefined);
  if (ports.evidence.size === 0 || head === undefined || state.retook === head) return ok(state);
  const held = await ports.pullHeld(context, state.pull.url);
  if (!held.ok) return ok({ ...state, evidence: unread(ports, context, held.error), retook: head });
  if (held.value) return ok(state);
  const missing = pushed === undefined ? await unshownAt(ports, context, state, signal) : [];
  if (missing.length > 0) return ok({ ...state, evidence: missing, retook: head });
  const evidence = await takenAgain(ports, context, { state, head }, signal, collectSeconds);
  return ok({ ...state, evidence, retook: head });
}

/**
 * Tells why the pictures of the head the review read cannot be taken: its checkout cannot be read, or may hold a fix it did not push, which a diff cut to its limit cannot rule out.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state, with the diff the review read.
 * @param signal Stops the read.
 * @returns An entry with the code for each provider, none when the checkout holds the change the review read.
 */
async function unshownAt(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<EvidenceEntry[]> {
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return unread(ports, context, tree.error);
  const now = bounded(tree.value.text);
  const same = !now.cut && !state.diff.cut && now.text === state.diff.text;
  return same ? [] : unshown(ports, context);
}

/**
 * Tells the host that no provider was asked to show the pull request, since its checkout held a fix that was not pushed.
 * @param ports The ports.
 * @param context The step's context.
 * @returns An entry with the code for each provider.
 */
function unshown(ports: CardPorts, context: StepContext): EvidenceEntry[] {
  return [...ports.evidence.keys()].map((mount) => {
    const found = problem(errors, 'error_evidence_unshown', { mount });
    ports.missed(context, mount, found);
    return { mount, failure: found.code };
  });
}

/**
 * Looks up a push of the fixes whose answer was lost: the branch still at the commit the push went onto had none, and a branch at a commit on that one that names the run in its trailer had this run's; any other commit, or a forge that cannot read one, is someone else's push, so the branch moved.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the reads.
 * @returns The state with the round's findings kept and the pushed commit, the state marked moved, absent, or the failure.
 */
export async function fixesFound(
  ports: CardPorts,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result<Posted | 'absent', CallFailure>> {
  const state = await carried(ports, context, context.step, Posted);
  if (!state.ok) return state;
  const target = await pushTarget(ports, state.value, signal);
  if (!target.ok) return target;
  const found = await pushFound(ports, target.value, signal);
  if (!found.ok) return found;
  if (found.value === 'absent') return ok('absent');
  const { project, review } = state.value;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const at = found.value.head;
  const moved = ok({ ...state.value, review: { ...review, moved: true } });
  if (forge.value.commitOf === undefined) return moved;
  const commit = await forge.value.commitOf(project.repository, at, signal);
  if (!commit.ok) return commit;
  const ours =
    commit.value.parents[0] === target.value.onto &&
    commit.value.message.split('\n').includes(runTrailer(context.runId));
  if (!ours) return moved;
  const tree = await ports.tree(state.value.slot, signal);
  if (!tree.ok) return tree;
  return ok(landed(state.value, { head: at, held: tree.value.changed }, tree.value.fingerprint));
}

/**
 * Builds the "Applied in" reply with the round's commit for each note the round applied, once per finding; a finding with no note, and a push that changed nothing, get none.
 * @param context The step's context.
 * @param review The posted review.
 * @returns The replies, without their repository and pull request.
 */
function appliedReplies(context: StepContext, review: Posted['review']): NoteReplies['replies'] {
  const { done = [], chosen = [], findings } = review;
  return findings.flatMap((finding) => {
    const commit = done.find((each) => each.id === finding.id)?.commit;
    if (finding.note === undefined || commit === undefined || !chosen.includes(finding.id))
      return [];
    const operation = operationId(`${context.runId}:note:${finding.id}:applied`, 0);
    return [
      { note: finding.note, body: `Applied in ${commit.slice(0, 7)}.`, operationId: operation },
    ];
  });
}

/**
 * Replies in the thread of each note, as one review where the forge can, else one reply each; a note someone deleted, and a forge that cannot reply in a thread, get none.
 * @param forge The project's forge.
 * @param state The posted state.
 * @param replies The replies.
 * @param signal Stops the calls.
 * @returns Nothing, or the failure.
 */
async function noteReplies(
  forge: Forge,
  state: Posted,
  replies: NoteReplies['replies'],
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  const { repository } = state.project;
  const pull = state.pull.number;
  if (replies.length === 0) return ok(undefined);
  if (forge.replyNotes !== undefined) {
    const sent = await forge.replyNotes({ repository, pull, replies }, signal);
    return !sent.ok && sent.error.kind !== 'not_found' ? sent : ok(undefined);
  }
  if (forge.replyNote === undefined) return ok(undefined);
  for (const reply of replies) {
    const sent = await forge.replyNote({ ...reply, repository, pull }, signal);
    if (!sent.ok && sent.error.kind !== 'not_found') return sent;
  }
  return ok(undefined);
}

/**
 * Withdraws the review's request for changes once a push left no blocker open, naming Edgar's newest commit; it never approves. A review with no blocker, a forge that cannot withdraw a review, and a refusal, such as a branch protection that keeps the review, change nothing and say nothing; only a failure worth trying again fails the step.
 * @param forge The project's forge.
 * @param state The posted state.
 * @param signal Stops the call.
 * @returns Nothing, or the failure to try again.
 */
async function withdrawn(
  forge: Forge,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  const { review } = state;
  const blockers = review.findings.filter((finding) => finding.severity === 'blocker');
  const open = new Set(openIds(review));
  const dismiss = forge.dismissReview;
  const commit = (review.done ?? []).findLast((each) => each.commit !== undefined)?.commit;
  if (
    dismiss === undefined ||
    review.id === undefined ||
    commit === undefined ||
    blockers.length === 0
  )
    return ok(undefined);
  if (blockers.some((finding) => open.has(finding.id))) return ok(undefined);
  const message = `The blockers are applied in ${commit.slice(0, 7)}.`;
  const { repository } = state.project;
  const done = await dismiss(
    { repository, pull: state.pull.number, review: review.id, message },
    signal,
  );
  return !done.ok && done.error.retry === 'temporary' ? done : ok(undefined);
}

/**
 * Posts nothing for a push the branch's move refused, which goes back to catch up or is given up first. Otherwise posts the review as the summary of the fix when it is not posted yet, or replies "Applied in" with the round's commit in the thread of each note the round applied, as one review where the forge can, which also resolves those threads, then withdraws the review's request for changes once no blocker is open.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The posted state.
 * @param signal Stops the calls.
 * @returns The state, with the review once it is posted here, or the failure.
 */
export async function threaded(
  ports: CardPorts,
  context: StepContext,
  state: Posted,
  signal: AbortSignal,
): Promise<Result<Posted, CallFailure>> {
  if (state.review.moved === true) return ok(state);
  if (state.review.id === undefined) {
    const { retook: _retook, ...unposted } = state;
    return summarized(ports, context, unposted, signal);
  }
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const sent = await noteReplies(forge.value, state, appliedReplies(context, state.review), signal);
  if (!sent.ok) return sent;
  const dismissed = await withdrawn(forge.value, state, signal);
  return dismissed.ok ? ok(state) : dismissed;
}

/**
 * Sums up a review on its pull request when it ends: what each round applied and in which commit, or that nothing was, why a fix was not pushed or that no answer came in time, what stays open, and which commits it did not read.
 * @param state The posted state.
 * @returns The lines, none for a review with no finding.
 */
function summaryOf(state: Posted): readonly string[] {
  const { review } = state;
  const { findings, done = [] } = review;
  if (findings.length === 0) return [];
  const open = openIds(review);
  const left =
    open.length === 0 ? [] : [`${listed(open)} ${open.length === 1 ? 'is' : 'are'} still open.`];
  const unread = unreadText(state);
  if (review.stopped !== undefined) return [review.stopped, ...left, ...unread];
  if (review.lapsed === true)
    return [...appliedText(done), 'No answer came within 24 hours.', ...left, ...unread];
  if (done.length === 0) return ['I applied nothing, as you asked.', ...unread];
  return [...appliedText(done), ...left, ...unread];
}

/**
 * Says the requested review and fixes were performed, only when the review applied every finding, at least one in a commit, with no answer missed and every newer commit reviewed, so a review done never claims more than was done.
 * @param state The posted state.
 * @returns The sentence, or none.
 */
function performedOf(state: Posted): readonly string[] {
  const { review } = state;
  const whole =
    review.stopped === undefined && review.lapsed !== true && review.reviewed === undefined;
  const fixed = (review.done ?? []).some((each) => each.commit !== undefined);
  return whole && fixed && openIds(review).length === 0 ? [performedText] : [];
}

/**
 * After a fix round that left findings to ask about, goes back to read the author's answers written since before the fix, so the review stays open; otherwise owes the summary of the review on the pull request, escaped, with how to go on once it ended, queues the review_done notice with it and moves the card to review, as the pull request now waits on its people, or, for a review that stopped, tells only whoever asked for it why and moves the card to waiting on them. A review with no finding, and a review posted after its fix that asked nothing since, said all on the pull request already. A push the branch's move refused goes back to catch up with the new head; one that moved more often than the run catches up is given up.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment and the notice join.
 * @param state The posted state.
 * @returns The same state, the jump back to the read of the answers, to the catch-up or to the post, or the jump that ends the run.
 */
export async function replied(
  ports: CardPorts,
  context: LocalContext,
  state: Posted,
): Promise<
  Result<
    Posted | Jump<'ended' | 'noted' | 'catch-up' | 'retake', Posted | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  if (catchesUp(state.review)) return ok(new Jump('catch-up', state));
  if (state.review.moved === true) {
    const reason = 'the branch moved during the fix';
    return ok(await givenUp(ports, context, state, { step: 'push', reason, text: movedText }));
  }
  const { chosen = [], text: _text, moved: _moved, ...review } = state.review;
  if (review.stopped === undefined && chosen.length > 0 && askIds(review).length > 0)
    return ok(new Jump('noted', { ...state, review }));
  const lines = summaryOf(state);
  const pictures = state.retook === undefined ? [] : retakenLines(ports, state);
  const ended = [[...lines, doneText].join(' '), ...pictures].join('\n\n');
  const summed = review.asks !== undefined && !state.asked.includes('apply');
  const done = Announcement.reviewed(review);
  if (done === undefined) await moved(ports, context, state, 'waiting', 'requester');
  else await moved(ports, context, state, done);
  if (lines.length > 0 && !summed)
    await comment(ports, context, state, 'reviewed', ended, 'source');
  const { number, url } = state.pull;
  const pull: NoticePull = {
    repository: state.project.repository,
    number,
    url,
    title: state.plan.title,
  };
  const unread = (state.rounds.at(-1)?.unreviewed ?? null) !== null;
  const none = unread ? 'Could not review it.' : 'Reviewed it and found nothing to change.';
  const said = [...lines, ...performedOf(state)].join(' ') || none;
  if (review.stopped === undefined)
    await ports.notify(
      context,
      reviewDone(state.input, pull, said),
      `review_done:${context.runId}`,
    );
  else await ports.unfinished(context, said);
  return ok(state);
}

/**
 * The evidence taken again of the review's push, for its summary, since the review it posted before the push shows the older commit's.
 * @param ports The ports, with the address kept images are linked under.
 * @param state The posted state.
 * @returns The sections, none when no provider gave one.
 */
function retakenLines(ports: Pick<CardPorts, 'publicAddress'>, state: Posted): string[] {
  return evidenceLines(state.evidence ?? [], ports.publicAddress).filter((line) => line !== '');
}

/** The halts that end a review declined, not failed: one a person or Edgar decided to stop, and an outside author's pull request. */
const declinedCodes: ReadonlySet<string> = new Set(['error_flow_declined', 'error_flow_read_only']);

/**
 * The last step: a finished review ends succeeded, a declined one cancelled with its reason, and any other halt with its problem after its comment was owed.
 * @param outcome The posted review, or the halt an earlier step handed on.
 * @returns The review, the cancel, or the stop.
 */
export async function closed(
  outcome: Posted | z.infer<typeof Halt>,
): Promise<Result<Posted | Cancel, CallFailure>> {
  if (!('halt' in outcome)) return ok(outcome);
  if (declinedCodes.has(outcome.halt.code)) return ok(new Cancel(outcome.halt));
  return err(stop(outcome.halt));
}
