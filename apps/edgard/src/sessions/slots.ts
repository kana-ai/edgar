import { cardAgents } from '@edgar/extension-workflows';
import {
  err,
  ok,
  problem,
  runId as runIdSchema,
  type Problem,
  type ProviderError,
  type Result,
  type RunId,
} from '@edgar/core';
import type { AgentRequest } from '@edgar/engine';
import type { DeclaredCheck, Repository } from '@edgar/runtime';
import { createHash } from 'node:crypto';
import { adoptedCheckout } from '../cards/history';
import { errors } from '../error';
import { refused, type PortDependencies, type Stages } from './opening';

/** The agents that analyse a card before any change is written; they read the code at the commit the problem was seen on, when the run names one. */
const analysisAgents: ReadonlySet<string> = new Set([
  cardAgents.triage,
  cardAgents.analyze,
  cardAgents.plan,
]);

/** The card.to-pr steps that analyse a card, whichever agent a project's `[stages]` gives them. */
const analysisSteps: ReadonlySet<string> = new Set(['triage', 'analyze', 'plan']);

/** A full commit id. */
const fullCommit = /^[0-9a-f]{40}$/;

/**
 * Names the slot of a run's pinned checkout with a UUID made from the run id, so every analysis session of the run, a resumed one too, finds the same folder.
 * @param run The run.
 * @returns The slot's id.
 */
function pinnedId(run: RunId): RunId {
  const hex = createHash('sha256').update(`seen:${run}`).digest('hex');
  const parts = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
  ];
  return runIdSchema.parse([...parts, hex.slice(20, 32)].join('-'));
}

/**
 * Makes the read-only checkout a run's analysis reads: a slot of its own, cloned from the mirror and detached at the commit the problem was seen on, so every line read is a line that ran; idempotent per run. A commit the repository does not hold removes the slot again.
 * shortcut: the run never removes the slot; the slot sweep does once it is a day untouched, since no run row names its folder.
 * @param dependencies The slots and git.
 * @param run The run.
 * @param repository The run's repository.
 * @param seen The full id of the commit the problem was seen on.
 * @returns The slot's path and the full commit it is at, `error_seen_commit_unknown`, or why the slot could not be made.
 */
async function pinnedSlot(
  dependencies: PortDependencies,
  run: RunId,
  repository: Repository,
  seen: string,
): Promise<Result<{ readonly path: string; readonly commit: string }, Problem>> {
  const id = pinnedId(run);
  const made = await dependencies.slots.create(id, repository);
  if (!made.ok) return made;
  const at = ['-C', made.value.path];
  const read = await dependencies.git.run([
    ...at,
    'rev-parse',
    '--verify',
    '--quiet',
    `${seen}^{commit}`,
  ]);
  const commit = read.ok ? read.value.trim() : '';
  if (!fullCommit.test(commit)) {
    await dependencies.slots.remove(id);
    const facts = { commit: seen, repository: repository.name };
    return err(problem(errors, 'error_seen_commit_unknown', facts));
  }
  const moved = await dependencies.git.run([...at, 'checkout', '--quiet', '--detach', commit]);
  return moved.ok ? ok({ path: made.value.path, commit }) : moved;
}

/**
 * Makes the run's slot, or for a retry from a stage past the checkout the slot of the run it retried, which must still be there, since a fresh one would hold none of the work, taken over at the commit the retry starts from.
 * @param dependencies The slots.
 * @param owner The run, the run whose checkout a retry works in, and the commit it starts from.
 * @param repository The repository.
 * @param base The base commit.
 * @returns The slot, `error_retry_checkout_gone`, or the slot service's failure.
 */
async function runSlot(
  dependencies: PortDependencies,
  owner: {
    readonly run: RunId;
    readonly checkout: RunId | undefined;
    readonly resumeAt: string | undefined;
  },
  repository: Repository,
  base: string | undefined,
): Promise<Result<{ readonly path: string }, Problem>> {
  const { run, checkout } = owner;
  if (checkout !== undefined && !(await dependencies.slots.check(checkout)).ok)
    return err(problem(errors, 'error_retry_checkout_gone', { run, checkout }));
  const slot = await dependencies.slots.create(checkout ?? run, repository, base);
  if (!slot.ok || owner.resumeAt === undefined) return slot;
  const adopted = await adoptedCheckout(dependencies, slot.value.path, run, owner.resumeAt);
  return adopted.ok ? slot : adopted;
}

/**
 * Borrows the slot a session reads: for an analysis agent of a run whose item names the commit it was seen on, the run's pinned checkout at that commit; otherwise, or when the pinned checkout cannot be made, which is logged with its code, the run's slot at the repository and base commit the workflow chose, which for a retry from a stage past the checkout is the slot of the run it retried, refused with `error_retry_checkout_gone` once that slot is gone, since a fresh one would hold none of the work. The run owns the slot, so a failed open leaves it.
 * @param dependencies The repository resolver, the slots, git and the logger.
 * @param request The step's request.
 * @returns The slot path, the commit of the pinned checkout or undefined for the run's slot, the run's project, its protected globs, its check commands and its stages, or why the slot could not be made.
 */
export async function slotFor(
  dependencies: PortDependencies,
  request: AgentRequest,
): Promise<
  Result<
    {
      readonly path: string;
      readonly project: string;
      readonly pinned: string | undefined;
      readonly protected: readonly string[];
      readonly checks: readonly DeclaredCheck[];
      readonly stages: Stages;
    },
    ProviderError
  >
> {
  const { runId } = request;
  const target = await dependencies.repositoryOf(runId);
  if (!target.ok) return err(refused(target.error, 'slot', runId));
  const {
    repository,
    base,
    project,
    checks,
    stages,
    seenCommit,
    protected: globs = [],
    checkout,
    resumeAt,
  } = target.value;
  const analysis = analysisAgents.has(request.agent) || analysisSteps.has(request.step);
  if (seenCommit !== undefined && analysis) {
    const pinned = await pinnedSlot(dependencies, runId, repository, seenCommit);
    if (pinned.ok)
      return ok({
        path: pinned.value.path,
        project,
        pinned: pinned.value.commit,
        protected: globs,
        checks,
        stages,
      });
    dependencies.logger.log('warn', 'analysis reads the run checkout, not the seen commit', {
      run: runId,
      code: pinned.error.code,
    });
  }
  const slot = await runSlot(dependencies, { run: runId, checkout, resumeAt }, repository, base);
  return slot.ok
    ? ok({ path: slot.value.path, project, pinned: undefined, protected: globs, checks, stages })
    : err(refused(slot.error, 'slot', repository.name));
}
