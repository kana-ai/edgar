import {
  err,
  inBackground,
  ok,
  operationId,
  problem,
  protectedPaths,
  type CallFailure,
  type CallKey,
  type CheckRun,
  type Forge,
  type PullRequest,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import {
  Cancel,
  Jump,
  PullWatch,
  type DeployWatch,
  type LocalContext,
  type StepContext,
} from '@edgar/engine';
import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { errors } from '../error';
import { pullTitle, reviewComment, type CiState } from './body';
import { Announcement, type FirstWords } from './announce';
import { decideCi, ranCheck, type CiAction, type CiInput } from '../verdicts/ci';
import { unjudged } from './revet';
import { deployWatchOf } from './deploy';
import { mergeWaitSeconds, partsPollSeconds, watchPassSeconds } from './catalog';
import {
  changeMergedText,
  changeOpenedText,
  changeStoppedText,
  ciStoppedText,
  closedText,
  heldText,
  overrodeText,
  openedText,
  partEndedText,
  pullLink,
  pullsReady,
  ranOf,
  outsideText,
} from '../shared/messages';
import type { CardPorts, PartPull } from '../shared/ports';
import { forgeOf, fresh, reviewOf, textOf } from './push';
import { verified } from './checks';
import { current, teamOnly } from './guards';
import { announced, comment, halted, moved, partsLeftOf, speaks } from './tracker';
import { carried } from '../shared/reply';
import { retaken } from './collect';
import {
  addedOf,
  apartOf,
  changeLines,
  isPremise,
  membersOf,
  mergedAll,
  partsOf,
  readyAll,
  siblingsOf,
  standOf,
  stoppedOf,
  withOutcomes,
} from './parts';
import { partHeld } from './vetting';
import { askHeld, heldWatch, owesQuestion } from './held';
import { heard } from './questions';
import { everyRound, outsideFindings } from '../verdicts/review';
import {
  Drafted,
  handedRoundLimit,
  keptName,
  keptNames,
  later,
  stop,
  type Halt,
  type Handed,
  type Moved,
  PartsMerging,
  type HeldAnswer,
  type PullClosed,
  type PullConflict,
  type PullHeld,
  type PullPartEnded,
  type PullPushed,
  type PullReadied,
  proofOnly,
  type Vetted,
} from '../shared/state';

type DraftedState = z.infer<typeof Drafted>;

/**
 * Reads checks of a commit; a check run asked to run again counts as still running until a newer run of its check replaces it, since the forge starts the new run a moment after it accepts the rerun.
 * shortcut: a check app that reruns a check in place, under the same id, waits until `ci_wait_minutes`; tell the runs apart by when they started if such an app shows up.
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
  const rerunning = new Set(state.ci.rerunning);
  const running = (check: CheckRun) => check.verdict === 'pending' || rerunning.has(check.id);
  return checks.value.some(running) ? ok('pending') : checks;
}

/** How long after a push the CI stage waits for a first check before it takes the repository as having no CI, as v1 did. */
const noCiMinutes = 3;

/**
 * How long the CI stage has waited since the push.
 * @param ports The ports, for the time.
 * @param state The drafted state.
 * @returns The milliseconds, NaN for a state drafted before the start was kept.
 */
function waitedOf(ports: CardPorts, state: DraftedState): number {
  const started = state.ci.startedAt === null ? Number.NaN : Date.parse(state.ci.startedAt);
  return ports.now().getTime() - started;
}

/**
 * Whether the head's repository runs CI: as the project says, except that a head no check reported on within three minutes of the push has none, and so does a head whose every check skipped once the minutes `ci_wait_minutes` allows have passed, so no test ran in CI and readiness rests on Edgar's own checks.
 * @param ports The ports, for the time.
 * @param state The drafted state.
 * @param head The head's finished checks.
 * @returns Expected or none.
 */
function ciOf(
  ports: CardPorts,
  state: DraftedState,
  head: readonly CheckRun[],
): 'expected' | 'none' {
  if (head.some(ranCheck)) return state.project.ci;
  const minutes = head.length === 0 ? noCiMinutes : ports.limits.ciWaitMinutes;
  if (waitedOf(ports, state) >= minutes * 60_000) return 'none';
  return state.project.ci;
}

/**
 * Whether the CI stage decided this head: ready, stopped, or a real failure for the fixer.
 * @param ci The CI progress.
 * @returns True once decided.
 */
export function settled(ci: DraftedState['ci']): boolean {
  return ci.ready !== null || ci.stopped !== null || ci.failing !== null;
}

/**
 * Records a real failure for the fixer, with the end of the first failing check's log; a log the forge cannot serve is null.
 * @param forge The forge.
 * @param state The drafted state.
 * @param failures The checks that failed for real.
 * @param signal Stops the read.
 * @returns The state with the failure.
 */
async function failed(
  forge: Forge,
  state: DraftedState,
  failures: readonly CheckRun[],
  signal: AbortSignal,
): Promise<DraftedState> {
  const first = failures[0];
  const read =
    first === undefined || forge.log === undefined
      ? undefined
      : await forge.log(state.project.repository, first.id, signal);
  const tail = read?.ok === true ? read.value.slice(-4000) : null;
  const check = failures.map((entry) => entry.name).join(', ');
  return { ...state, ci: { ...state.ci, failing: { check, tail } } };
}

/**
 * Waits on checks still running: the engine looks again later, until the CI stage has waited the minutes `ci_wait_minutes` allows since the draft opened, when the pull request stays a draft and the run tells the card why; a state drafted before the start was kept waits with no limit.
 * @param ports The ports, for the time and the limit.
 * @param state The drafted state.
 * @returns The stopped state, or the later the engine requeues.
 */
function pending(ports: CardPorts, state: DraftedState): Result<DraftedState, CallFailure> {
  if (waitedOf(ports, state) >= ports.limits.ciWaitMinutes * 60_000)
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
    head
      .filter((check) => check.verdict !== 'passed' && ranCheck(check))
      .map((check) => check.name),
  );
  if (failing.size === 0 || state.ci.base !== null) return ok(state.ci);
  const base = await finished(forge, state, state.slot.base, signal);
  if (!base.ok) return base;
  if (base.value === 'pending') return ok('pending');
  if (state.ci.baseRerun) return ok({ ...state.ci, base: [...base.value] });
  const asked: string[] = [];
  for (const check of base.value.filter(
    (entry) => failing.has(entry.name) && entry.verdict !== 'passed',
  )) {
    const rerun = await forge.rerun(state.project.repository, check.id, signal);
    if (!rerun.ok && rerun.error.kind === 'denied')
      return ok({ ...state.ci, baseRerun: true, base: [] });
    if (!rerun.ok) return rerun;
    asked.push(check.id);
  }
  return ok({ ...state.ci, baseRerun: true, rerunning: [...state.ci.rerunning, ...asked] });
}

/** The message of the empty commit that runs a pull request's checks again when the forge refuses to rerun them one by one. */
const rerunMessage = 'Run the checks again';

/**
 * The trailer that names a CI cycle's call on its empty commit, so a lost answer to the commit can be told from someone else's push.
 * @param key The cycle's call key.
 * @returns The trailer line.
 */
function callTrailer(key: CallKey): string {
  return `Edgar-Call: ${key}`;
}

/**
 * Finds the empty commit an earlier send of the same cycle made before its answer was lost: the run's branch moved from the head the cycle read to a commit on it that names the cycle's call key. A forge that cannot read a commit finds none.
 * @param forge The forge.
 * @param state The drafted state.
 * @param key The cycle's call key.
 * @param signal Stops the reads.
 * @returns The commit, undefined when there is none, or the failure of a read.
 */
async function madeBefore(
  forge: Forge,
  state: DraftedState,
  key: CallKey,
  signal: AbortSignal,
): Promise<Result<{ readonly sha: string } | undefined, CallFailure>> {
  const head = await forge.head(state.project.repository, state.branch, signal);
  if (!head.ok) return head;
  const at = head.value;
  if (at === undefined || at === state.head || forge.commitOf === undefined) return ok(undefined);
  const commit = await forge.commitOf(state.project.repository, at, signal);
  if (!commit.ok) return commit;
  const ours =
    commit.value.parents[0] === state.head &&
    commit.value.message.split('\n').includes(callTrailer(key));
  return ok(ours ? { sha: at } : undefined);
}

/**
 * Re-runs head checks and counts each rerun by name. When the forge refuses to rerun a check, as a GitHub App without write on Actions or Checks does, one empty commit on the run's own branch runs every check again, and counts as a rerun of each refused check, and its CI waits a while for every check the head before reported; a squash merge drops it. When the forge refuses the empty commit too, each refused check spends all its reruns, so its failure counts as real and goes to the fixer by name.
 * The empty commit names the cycle's call key in a trailer, so a send of the same cycle after a lost answer finds that commit and makes no second one.
 * @param forge The forge.
 * @param state The drafted state, with the CI progress so far.
 * @param checks The checks to rerun, by id, and the head's checks, to name them.
 * @param maxReruns How many reruns one check gets.
 * @param call The cycle's call key and the signal that stops the calls.
 * @returns The state with the reruns spent and the head they run on, or a failure to try again, or a moved branch.
 */
async function rerun(
  forge: Forge,
  state: DraftedState,
  checks: { readonly ids: readonly string[]; readonly head: readonly CheckRun[] },
  maxReruns: number,
  call: { readonly key: CallKey; readonly signal: AbortSignal },
): Promise<Result<DraftedState, CallFailure>> {
  const { key, signal } = call;
  const reruns = { ...state.ci.reruns };
  const refused: string[] = [];
  const asked: string[] = [];
  const rerunning = () => [...state.ci.rerunning, ...asked].slice(-200);
  const names = keptNames(checks.head.map((check) => check.name));
  const spent = (head: string) => {
    const expected = head === state.head ? state.ci.expected : names;
    return ok({ ...state, head, ci: { ...state.ci, reruns, rerunning: rerunning(), expected } });
  };
  for (const check of checks.head.filter((entry) => checks.ids.includes(entry.id))) {
    const done = await forge.rerun(state.project.repository, check.id, signal);
    if (!done.ok && done.error.kind !== 'denied') return done;
    if (done.ok) {
      reruns[check.name] = (reruns[check.name] ?? 0) + 1;
      asked.push(check.id);
    } else refused.push(check.name);
  }
  if (refused.length === 0) return spent(state.head);
  const earlier = await madeBefore(forge, state, key, signal);
  if (!earlier.ok) return earlier;
  const made =
    earlier.value === undefined
      ? await forge.commit(
          {
            repository: state.project.repository,
            branch: state.branch,
            expectedHead: state.head,
            message: `${rerunMessage}\n\n${callTrailer(key)}`,
            files: [],
            signOff: state.project.signOff,
          },
          signal,
        )
      : ok(earlier.value);
  if (!made.ok && (made.error.retry === 'temporary' || made.error.kind === 'conflict')) return made;
  for (const name of refused) reruns[name] = made.ok ? (reruns[name] ?? 0) + 1 : maxReruns;
  return spent(made.ok ? made.value.sha : state.head);
}

/**
 * What the CI decision reads for one head.
 * @param ports The ports, for the limits and the time.
 * @param state The drafted state.
 * @param head The head's finished checks.
 * @param ci The CI progress with the base.
 * @returns The CI input.
 */
function inputOf(
  ports: CardPorts,
  state: DraftedState,
  head: readonly CheckRun[],
  ci: DraftedState['ci'],
): CiInput {
  return {
    head,
    base: ci.base ?? undefined,
    reruns: new Map(Object.entries(ci.reruns)),
    maxReruns: ports.limits.maxRepairs,
    ci: ciOf(ports, state, head),
    verify: ranOf(state).any ? state.verify.verdict : 'no_checks',
  };
}

/** The most minutes a new head waits for the checks the head before reported to start on it, before CI decides with what reported. */
const settleMinutes = 10;

/**
 * Names the expected checks this head has not reported yet.
 * @param expected The checks the head waits for.
 * @param head This head's finished checks.
 * @returns The names, none once every one reported.
 */
function unreportedOf(expected: readonly string[], head: readonly CheckRun[]): string[] {
  const names = new Set(head.map((check) => keptName(check.name)));
  return expected.filter((name) => !names.has(name));
}

/** How far back the pull requests merged into the base are read for the checks a first head waits for. */
const learnDays = 30;

/**
 * The checks a head waits for a while before CI decides ready: those the head before reported, or, for a head with none, those that ran on the head of the newest pull request merged lately into the same base, since a check another app starts can register a while after the push. A forge that cannot list merged pull requests, or a read that fails, waits for none.
 * @param ports The ports, for the time.
 * @param forge The forge.
 * @param state The drafted state.
 * @param signal Stops the reads.
 * @returns The names.
 */
async function expectedOf(
  ports: CardPorts,
  forge: Forge,
  state: DraftedState,
  signal: AbortSignal,
): Promise<readonly string[]> {
  if (state.ci.expected.length > 0 || forge.closedPulls === undefined) return state.ci.expected;
  const { repository, defaultBranch } = state.project;
  const since = new Date(ports.now().getTime() - learnDays * 24 * 60 * 60_000);
  const request = { repository, base: defaultBranch, since, fresh: false, pages: 1 };
  const closed = await forge.closedPulls(request, inBackground(signal));
  const merged = closed.ok ? closed.value.find((pull) => pull.state === 'merged') : undefined;
  if (merged === undefined) return [];
  const pull = await forge.pull(repository, merged.number, signal);
  if (!pull.ok) return [];
  const checks = await forge.checks(repository, pull.value.headSha, signal);
  return checks.ok ? keptNames(checks.value.filter(ranCheck).map((check) => check.name)) : [];
}

/**
 * Whether the head still waits for a check it expects, as `expectedOf` says, since a check another app starts can register a while after the push: at most `settleMinutes`, and never past `ci_wait_minutes`. A check that ran on the head before only for some paths or events may never come, so the wait stays bounded.
 * @param ports The ports, for the time and the limit.
 * @param state The drafted state.
 * @param missing The checks not reported yet.
 * @returns True while it waits.
 */
function settling(ports: CardPorts, state: DraftedState, missing: readonly string[]): boolean {
  const window = Math.min(settleMinutes, ports.limits.ciWaitMinutes) * 60_000;
  return missing.length > 0 && waitedOf(ports, state) < window;
}

/**
 * One CI cycle on the head commit: waits for its checks within `ci_wait_minutes`, or three minutes for a first check before it takes the repository as having no CI, and for a check that ran rather than skipped within `ci_wait_minutes`, and, before it decides ready, for the checks it expects, as `expectedOf` says, to start on this one, at most `settleMinutes`, keeping the checks it learned so the next cycle reads them from the state, while a real failure goes to the fixer at once; re-runs base and flaky checks up to `max_repairs` times each, and records the ready or stop decision, or a real failure for the fixer, with the names this head reported; a cycle after the decision passes the state on.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @param signal Stops the calls.
 * @param key The cycle's call key, which names its empty commit.
 * @returns The state with the CI progress, a later, or the stop.
 */
export async function cycled(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
  key: CallKey,
): Promise<Result<DraftedState, CallFailure>> {
  if (settled(state.ci)) return ok(state);
  const project = await current(ports, context, state, signal);
  if (!project.ok) return project;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const head = await finished(forge.value, state, state.head, signal);
  if (!head.ok) return head;
  if (head.value === 'pending') return pending(ports, state);
  const ci = await based(forge.value, state, head.value, signal);
  if (!ci.ok) return ci;
  if (ci.value === 'pending') return pending(ports, state);
  const reported = { ...ci.value, reported: keptNames(head.value.map((check) => check.name)) };
  const action = decideCi(inputOf(ports, state, head.value, ci.value)).action;
  const expected =
    action.kind === 'ready' && action.basis === 'forge'
      ? await expectedOf(ports, forge.value, state, signal)
      : state.ci.expected;
  const missing = unreportedOf(expected, head.value);
  if (action.kind === 'ready' && settling(ports, state, missing))
    return expected === state.ci.expected
      ? pending(ports, state)
      : ok({ ...state, ci: { ...state.ci, expected: [...expected] } });
  const decided = { forge: forge.value, head: head.value, missing };
  return acted(ports, { ...state, ci: reported }, action, decided, { key, signal });
}

/**
 * Carries out the CI decision on a head: waits, re-runs, records ready with the checks it read and those that had not reported when CI decided, or records the stop or the real failure for the fixer.
 * @param ports The ports.
 * @param state The drafted state, with the CI progress so far.
 * @param action The decision.
 * @param read The forge, the head's finished checks, and the checks the head before reported that this one never did.
 * @param call The cycle's call key and the signal that stops the calls.
 * @returns The state with the CI progress, a later, or the failure.
 */
async function acted(
  ports: CardPorts,
  state: DraftedState,
  action: CiAction,
  read: {
    readonly forge: Forge;
    readonly head: readonly CheckRun[];
    readonly missing: readonly string[];
  },
  call: { readonly key: CallKey; readonly signal: AbortSignal },
): Promise<Result<DraftedState, CallFailure>> {
  const { forge, head, missing } = read;
  switch (action.kind) {
    case 'wait':
      return pending(ports, state);
    case 'rerun':
      return rerun(forge, state, { ids: action.checks, head }, ports.limits.maxRepairs, call);
    case 'ready': {
      const checks = head.map(({ name, verdict }) => ({ name, verdict }));
      const unreported = missing.length === 0 ? {} : { unreported: [...missing] };
      const ready = {
        ...action,
        flaky: [...action.flaky],
        baseFailing: [...action.baseFailing],
        checks,
        ...unreported,
      };
      return ok({ ...state, ci: { ...state.ci, ready } });
    }
    case 'stop': {
      if (action.reason === 'real_failures')
        return ok(await failed(forge, state, action.failures, call.signal));
      const stopped = { reason: action.reason, checks: action.failures.map((check) => check.name) };
      return ok({ ...state, ci: { ...state.ci, stopped } });
    }
    default:
      action satisfies never;
      throw new Error('unreachable');
  }
}

/** A line git starts a conflict's sides with: seven < or > signs, then a space or nothing. */
const conflictMarker = /^(?:<{7}|>{7})(?: |$)/m;

/**
 * Lists the files of the catch-up under way that still hold a conflict marker; none outside a catch-up.
 * @param ports The ports, for the reads.
 * @param state The drafted state.
 * @returns The paths, or the failure of a read.
 */
async function marked(
  ports: CardPorts,
  state: DraftedState,
): Promise<Result<readonly string[], CallFailure>> {
  const found: string[] = [];
  for (const path of state.catchUp.merging === null ? [] : state.catchUp.conflicts) {
    const read = await ports.read(state.slot, path);
    if (!read.ok) return read;
    const text = read.value === null ? '' : new TextDecoder().decode(read.value);
    if (conflictMarker.test(text)) found.push(path);
  }
  return ok(found);
}

/**
 * Runs the project's checks again on the CI fixer's change, or on a catch-up's merge, as verify does: a pass keeps the verdict for the push, a refusal hands its first failed check's output back to the fixer; a catch-up whose files still hold conflict markers fails before any check runs.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state after the fix or the merge.
 * @param signal Stops the checks.
 * @returns The state with the verdict, the failure for the fixer or the catch-up's failure, or the stop.
 */
export async function rechecked(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState, CallFailure>> {
  const left = await marked(ports, state);
  if (!left.ok) return left;
  if (left.value.length > 0) {
    const failure = `Conflict markers remain in ${left.value.join(', ')}.`;
    return ok({ ...state, catchUp: { ...state.catchUp, failure } });
  }
  const ran = await verified(ports, context, state, signal);
  if (!ran.ok) return ran;
  if (!('refusal' in ran.value)) {
    const { unchecked: _unchecked, ...checked } = state;
    return ok({ ...checked, verify: ran.value.verify });
  }
  const output = ran.value.outputs[0];
  const failing = output ?? { check: 'my checks', tail: ran.value.refusal.message };
  return ok({ ...state, ci: { ...state.ci, failing } });
}

/**
 * Keeps that nobody was told of the pull request yet: it just opened as a draft, and nothing announces it until it is ready for review.
 * @param state The drafted state.
 * @returns The state marked unannounced.
 */
export function opened(state: DraftedState): Result<DraftedState, CallFailure> {
  return ok({ ...state, unannounced: true });
}

/**
 * Updates the pull request's body with CI's outcome and the pull requests the other parts of a change across repositories opened by then, once per head: the operation id comes from the run and the head, so a replay asks the forge for the write it already made, which the forge skips; a forge that cannot edit pull requests keeps the body it opened with.
 * @param ports The ports.
 * @param context The step's context, for the run id.
 * @param forge The forge.
 * @param state The drafted state after the CI cycles.
 * @param ci CI's outcome.
 * @param signal Stops the call.
 * @param left Edgar's decision, when a person set the pull request otherwise since Edgar's last one, so the body says what Edgar would have done.
 * @returns Nothing, or the failure.
 */
async function described(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  state: DraftedState,
  ci: CiState,
  signal: AbortSignal,
  left: Marked | undefined,
): Promise<Result<void, CallFailure>> {
  if (forge.editBody === undefined) return ok(undefined);
  const [pulls, naming] = await Promise.all([ports.parts(context), ports.naming(context)]);
  if (!pulls.ok) return pulls;
  if (!naming.ok) return naming;
  const { body } = textOf(state, ports, ci, pulls.value, naming.value, left);
  return forge.editBody(
    {
      repository: state.project.repository,
      pull: state.pull.number,
      body,
      operationId: operationId(`${context.runId}:body:${state.head}${picturesKey(state)}`, 0),
    },
    signal,
  );
}

/**
 * Names the pictures a body shows, so a body written again at the same head with other pictures is not taken for the one written before.
 * @param state The drafted state.
 * @returns The suffix of the body's operation, none for a state with no evidence.
 */
function picturesKey(state: DraftedState): string {
  if (state.evidence === undefined) return '';
  return `:${createHash('sha256').update(JSON.stringify(state.evidence)).digest('hex').slice(0, 16)}`;
}

/**
 * Takes the evidence again of a head pushed since the pictures the body shows, and, for a stopped CI repair the run ends on, writes it into the body with CI stopped, since the run still holds the branch and no later step writes the body; a body that cannot be written is noted on the run's log and never stops the run from ending as it should.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @param signal Stops the providers and the call.
 * @returns The state with the evidence, or the failure.
 */
export async function retook(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState, CallFailure>> {
  const taken = await retaken(ports, context, state, signal);
  if (!taken.ok || taken.value.stopping !== true) return taken;
  const { stopped } = taken.value.ci;
  if (stopped === null) return taken;
  const forge = forgeOf(ports, state.project.mount);
  const outcome: CiState = { kind: 'stopped', reason: stopped.reason, checks: stopped.checks };
  const written = forge.ok
    ? await described(ports, context, forge.value, taken.value, outcome, signal, undefined)
    : forge;
  if (!written.ok)
    ports.unposted(
      context,
      problem(errors, 'error_body_unwritten', { reason: written.error.kind }),
    );
  return taken;
}

/**
 * Posts what the review did as one comment on the pull request, the same summary and lines as the body's review fold, once per run and pull request: the operation id comes from both, so a retried step, or the same run deciding on a later head, finds the comment it already posted and the forge skips it, while a later run on the pull request posts its own. The comment goes out as a review that only comments, with no notes, through the forge the workflow is given, so the text a public repository must not show is dropped as from the body. A forge that cannot post a review posts none, and a post that fails is noted on the run's log and never fails the run, since the body carries the same fold.
 * @param ports The ports, for the run's log.
 * @param context The step's context, for the run id.
 * @param forge The forge.
 * @param state The drafted state.
 * @param commit The pull request's head commit, which the review is posted on.
 * @param signal Stops the call.
 * @returns Nothing.
 */
async function reviewNoted(
  ports: Pick<CardPorts, 'unposted'>,
  context: StepContext,
  forge: Forge,
  state: DraftedState,
  commit: string,
  signal: AbortSignal,
): Promise<void> {
  if (forge.review === undefined) return;
  const posted = await forge.review(
    {
      repository: state.project.repository,
      pull: state.pull.number,
      commit,
      verdict: 'comment',
      body: reviewComment(reviewOf(state)),
      notes: [],
      operationId: operationId(`${context.runId}:review-comment:${state.pull.number}`, 0),
    },
    signal,
  );
  if (!posted.ok) ports.unposted(context, posted.error);
}

/** Whether a pull request is a draft or ready for review. */
type Marked = NonNullable<DraftedState['marked']>;

/**
 * What Edgar decides for a pull request: a draft when CI stopped it or a person asked for one; ready when the verifier shipped it or held it only for proof no check here can give, as `proofOnly` says, since a reviewer reads what is untested in the body; a draft for what the review left open or a push nobody judged, and for another part declined, until a person asks to mark it ready; a person's ask readies one review left findings open on only when the person said they checked them, as the answer to a held draft's question says, and never one a push nobody judged holds.
 * @param state The drafted state.
 * @returns The decision.
 */
function decisionOf(state: DraftedState): Marked {
  const { vetting } = state;
  const asks = askedOn(state);
  if (state.ci.stopped !== null || asks?.mark === 'draft') return 'draft';
  if (vetting.verdict !== 'hold' || proofOnly(vetting)) return 'ready';
  const open =
    ((vetting.leftOpen ?? []).length > 0 && asks?.checked !== true) || vetting.unjudged === true;
  return asks?.mark === 'ready' && !open ? 'ready' : 'draft';
}

/**
 * What a person's comment asked Edgar to do on the head Edgar decides on now: an ask holds only on the head it was handed over at, so a catch-up, a repair or anyone's later push drops it.
 * @param state The drafted state.
 * @returns The asks, or undefined.
 */
function askedOn(state: DraftedState): DraftedState['asks'] {
  return state.asks?.head === state.head ? state.asks : undefined;
}

/**
 * Writes CI's outcome into the body, then marks the pull request as Edgar decides, as `heldForChange` holds it for a change across repositories, whose pull requests all turn ready together, as `releasedMembers` says: ready once CI decided so, also for a hold that asks only for proof, as `decisionOf` says; a draft for a change held for more than proof, also after the verifier judged it again with CI's result, or one CI stopped, as a later push can find it ready. A pull request merged or closed meanwhile goes straight back to the merge wait with no kept end, since its watcher hears it at once. A branch head that moved past the head CI and the verifier decided on, as a push nobody handed over yet makes, is held as unjudged, so the pull request stays a draft until the merge wait decides on that head. A draft or ready a person set holds only on the head Edgar last decided on; on every new head Edgar decides afresh, and keeps the choice it overrode for the card. A forge that cannot turn one back into a draft leaves it as it is; a cycle that never decided ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state after the CI cycles.
 * @param signal Stops the calls.
 * @returns The state with what Edgar left the pull request as, the merge wait's watch, or the failure.
 */
export async function readied(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState | z.infer<typeof PullWatch>, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const { ready, stopped } = state.ci;
  const outcome: CiState | null =
    stopped === null ? ready : { kind: 'stopped', reason: stopped.reason, checks: stopped.checks };
  if (outcome === null)
    return err(stop(problem(errors, 'error_ci_stopped', { reason: 'undecided', checks: 'none' })));
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const pull = await forge.value.pull(state.project.repository, state.pull.number, signal);
  if (!pull.ok) return pull;
  if (pull.value.state !== 'open') return ok(watchOf(state));
  if (askedOn(state)?.close === true)
    return closedAsked(ports, context, { forge: forge.value, state, signal });
  const { overrode: _overrode, ...fresh } = state;
  const judged = pull.value.headSha === state.head ? fresh : heldUnjudged(fresh);
  const members = await changeMembersOf(ports, context, judged);
  if (!members.ok) return members;
  const marks = heldForChange(judged, members.value, marksOf(judged, pull.value));
  const edited = await described(ports, context, forge.value, judged, outcome, signal, marks.left);
  if (!edited.ok) return edited;
  await reviewNoted(ports, context, forge.value, judged, pull.value.headSha, signal);
  if (marks.left !== undefined) return ok(judged);
  if (marks.decided === 'ready' && members.value.length > 0 && readyAll(members.value)) {
    const released = await releasedMembers(ports, members.value, signal);
    if (!released.ok) return released;
  }
  const repository = state.project.repository;
  const marked = await markedAs(forge.value, repository, state.pull.number, marks, signal);
  if (!marked.ok) return marked;
  const overrode = marks.changed && marked.value !== marks.now ? { overrode: marks.now } : {};
  const asked = await reviewAsked(forge.value, context, judged, marked.value, signal);
  if (!asked.ok) return asked;
  return ok({ ...judged, marked: marked.value, markedAt: pull.value.headSha, ...overrode });
}

/**
 * Closes the pull request a person asked to close, in answer to its held draft's question, and goes back to the merge wait with no kept end, since its watcher hears the close at once and ends the run as for any pull request closed without a merge; a forge that cannot close one leaves it open, and the wait goes on with the end the question kept.
 * @param ports The ports.
 * @param context The step's context.
 * @param asked The forge, the drafted state and what stops the call.
 * @returns The merge wait's watch, or the failure of the close.
 */
async function closedAsked(
  ports: CardPorts,
  context: StepContext,
  asked: { readonly forge: Forge; readonly state: DraftedState; readonly signal: AbortSignal },
): Promise<Result<z.infer<typeof PullWatch>, CallFailure>> {
  const { forge, state, signal } = asked;
  if (forge.close === undefined) return ok(await restingWatch(ports, context, state));
  const closed = await forge.close(state.project.repository, state.pull.number, signal);
  return closed.ok ? ok(watchOf(state)) : closed;
}

/**
 * Reads the other members of a change across repositories for the run that planned it; a part and a run in one repository read none.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @returns The members, or the failure.
 */
async function changeMembersOf(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
): Promise<Result<PartPull[], CallFailure>> {
  if (!speaks(state) || siblingsOf(state).length === 0) return ok([]);
  const pulls = await ports.parts(context);
  return pulls.ok ? ok(partsOf(state, pulls.value)) : pulls;
}

/**
 * Holds the pull request of a change across repositories as a draft while Edgar would mark it ready, so every pull request of the change turns ready together: a part's always, since the run that planned the change marks it, and that run's own until every other member is ready, as `readyAll` says. A part takes a ready mark the run that planned the change made as Edgar's own decision, never as a person's, so a later decision may turn it back.
 * @param state The drafted state.
 * @param members The other members, read by the run that planned the change.
 * @param marks The marks as Edgar reads them for a pull request on its own.
 * @returns The marks for the change.
 */
function heldForChange(state: DraftedState, members: readonly PartPull[], marks: Marks): Marks {
  const part = !speaks(state);
  if (!part && members.length === 0) return marks;
  const own = part ? { ...marks, changed: false, left: undefined } : marks;
  const waits = part || !readyAll(members);
  return own.decided === 'ready' && own.now === 'draft' && waits
    ? { ...own, decided: 'draft' }
    : own;
}

/**
 * Marks ready the pull request of every other member that told the run that planned the change it is ready, on the forge its project uses, before that run marks its own; one already ready, merged or closed is left, and so is one on a forge the run cannot reach or that refuses, which stays as its part left it.
 * @param ports The forges.
 * @param members The other members.
 * @param signal Stops the calls.
 * @returns Nothing, or a temporary failure, after which the step is tried again.
 */
async function releasedMembers(
  ports: Pick<CardPorts, 'forges'>,
  members: readonly PartPull[],
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  for (const member of members) {
    const forge = member.mount === undefined ? undefined : ports.forges.get(member.mount);
    if (member.ready !== true || member.number === undefined || forge === undefined) continue;
    const pull = await forge.pull(member.repository, member.number, signal);
    if (!pull.ok && pull.error.retry === 'temporary') return pull;
    if (!pull.ok || pull.value.state !== 'open' || !pull.value.draft) continue;
    const readied = await forge.ready(member.repository, member.number, signal);
    if (!readied.ok && readied.error.retry === 'temporary') return readied;
  }
  return ok(undefined);
}

/**
 * Holds a change whose branch moved past the head Edgar decided on: the verdict joined with an unjudged one, and no check of Edgar's run on that head.
 * @param state The drafted state.
 * @returns The held state.
 */
function heldUnjudged(state: DraftedState): DraftedState {
  return { ...state, vetting: joined(state.vetting, unjudged), verify: noneRan, unchecked: true };
}

/** What Edgar decides for the pull request, what it is now, whether a person changed it since Edgar's last decision, and what Edgar leaves in place of a person's choice on the head it last decided on. */
interface Marks {
  readonly decided: Marked;
  readonly now: Marked;
  readonly changed: boolean;
  readonly left: Marked | undefined;
}

/**
 * Asks the forge for a review of a pull request a person asked a review of in a comment, once Edgar marked it ready, once for each push handed over; a forge that cannot be asked, or refuses, is left as it is, since the pull request is ready either way.
 * @param forge The forge.
 * @param context The step's context.
 * @param state The drafted state.
 * @param marked What Edgar left the pull request as.
 * @param signal Stops the call.
 * @returns Nothing, or a temporary failure.
 */
async function reviewAsked(
  forge: Forge,
  context: StepContext,
  state: DraftedState,
  marked: Marked,
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  const request = forge.requestReview;
  if (askedOn(state)?.review !== true || marked !== 'ready' || request === undefined)
    return ok(undefined);
  const operation = operationId(`${context.runId}:review-request:${state.handed ?? 0}`, 0);
  const asked = await request(state.project.repository, state.pull.number, operation, signal);
  return !asked.ok && asked.error.retry === 'temporary' ? asked : ok(undefined);
}

/**
 * Reads the pull request's marks against Edgar's decision: a person's change holds only while the branch's head is still the head Edgar last decided on.
 * @param state The drafted state, with Edgar's last decision and its head.
 * @param pull The pull request as the forge has it.
 * @returns The marks.
 */
function marksOf(state: DraftedState, pull: Pick<PullRequest, 'draft' | 'headSha'>): Marks {
  const decided = decisionOf(state);
  const now: Marked = pull.draft ? 'draft' : 'ready';
  const changed = state.marked !== undefined && now !== state.marked;
  const held =
    changed &&
    pull.headSha === state.markedAt &&
    now !== decided &&
    askedOn(state)?.mark === undefined;
  return { decided, now, changed, left: held ? decided : undefined };
}

/**
 * Marks a pull request as Edgar decided, with no call when it already is; a forge that cannot turn one back into a draft leaves it ready.
 * @param forge The forge.
 * @param repository The repository.
 * @param number The pull request's number.
 * @param marks What Edgar decided, and what the pull request is now.
 * @param signal Stops the call.
 * @returns What the pull request is left as, or the failure.
 */
async function markedAs(
  forge: Forge,
  repository: RepositoryName,
  number: number,
  marks: { readonly decided: Marked; readonly now: Marked },
  signal: AbortSignal,
): Promise<Result<Marked, CallFailure>> {
  const { decided, now } = marks;
  if (decided === now) return ok(now);
  if (decided === 'ready') {
    const readied = await forge.ready(repository, number, signal);
    return readied.ok ? ok(decided) : readied;
  }
  if (forge.toDraft === undefined) return ok(now);
  const drafted = await forge.toDraft(repository, number, signal);
  return drafted.ok ? ok(decided) : drafted;
}

/**
 * What the merge wait watches: the forge mount, repository and pull request, whether nobody was told of it yet, so the wait also hears a person mark it ready, and that the run decided whether its draft owes a question, so the watch sends no word for the draft.
 * @param state The ready state.
 * @returns The watch, the input the engine's pull watcher reads.
 */
function watchOf(state: DraftedState): z.infer<typeof PullWatch> {
  return {
    mount: state.project.mount,
    repository: state.project.repository,
    number: state.pull.number,
    announce: state.unannounced === true,
    ...(siblingsOf(state).length === 0 ? {} : { parts: true as const }),
    asked: true,
  };
}

/** The code the stored port gives for a step this run never stored, as a wait it never entered. */
const neverStored = 'error_step_input_missing';

/**
 * The end a wait kept in its stored watch; none for a wait the run never entered, and none, logged, for a watch that cannot be read.
 * @param ports The ports.
 * @param context The step's context.
 * @param step The wait.
 * @returns The end, or undefined.
 */
async function keptUntil(
  ports: Pick<CardPorts, 'stored' | 'unkept'>,
  context: StepContext,
  step: string,
): Promise<string | undefined> {
  const raw = await ports.stored(context, step);
  if (!raw.ok && 'code' in raw.error && raw.error.code === neverStored) return undefined;
  const watch = raw.ok ? PullWatch.safeParse(raw.value) : undefined;
  if (watch?.success === true) return watch.data.until;
  const reason = raw.ok ? 'it has another shape' : raw.error.kind;
  ports.unkept(context, problem(errors, 'error_wait_end_unread', { reason }));
  return undefined;
}

/**
 * The merge wait's watch for a run that goes back to it with no new decision while its pull request stays open, keeping the end of the merge wait or held draft's question it rested in last, so going back never restarts it: the later of the two, since a new decision only moves the end later, and never sooner than `endFrom` allows; with no end before either kept one, or when neither reads, so the wait gets its own length.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @returns The watch.
 */
async function restingWatch(
  ports: Pick<CardPorts, 'stored' | 'unkept' | 'now'>,
  context: StepContext,
  state: DraftedState,
): Promise<z.infer<typeof PullWatch>> {
  const ends = await Promise.all(['merge', 'held'].map((step) => keptUntil(ports, context, step)));
  const kept = ends.filter((end) => end !== undefined);
  const until = kept.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
  return { ...watchOf(state), ...(until === undefined ? {} : { until: endFrom(ports, until) }) };
}

/**
 * A kept end, moved to one pull watch pass from now when it is sooner, so the watcher always checks the pull request once before the wait ends; an end already passed would otherwise end the wait before anyone heard a merge.
 * @param ports The ports, for the time.
 * @param until The kept end.
 * @returns The end.
 */
function endFrom(ports: Pick<CardPorts, 'now'>, until: string): string {
  const floor = ports.now().getTime() + watchPassSeconds * 1000;
  return Date.parse(until) < floor ? new Date(floor).toISOString() : until;
}

/**
 * When a merge wait entered now ends: the merge wait's length from now.
 * @param ports The ports, for the time.
 * @returns The end.
 */
function mergeEnd(ports: Pick<CardPorts, 'now'>): string {
  return new Date(ports.now().getTime() + mergeWaitSeconds * 1000).toISOString();
}

/**
 * The end a merge wait, or a held draft's question, keeps across wakes, which the engine ends the wait by, so a word that changes nothing never restarts it; a watch kept before it said so ends at its own limit.
 * @param watch The wait's watch.
 * @returns The end, or undefined.
 */
export function endOf(watch: z.infer<typeof PullWatch>): Date | undefined {
  return watch.until === undefined ? undefined : new Date(watch.until);
}

/**
 * Keeps the end of the wait a word woke the run from on the wait it goes back to, so waking to ask, to remind or to go back never restarts the merge wait, never sooner than `endFrom` allows; a watch kept before it had an end gets one from now, once.
 * @param ports The ports, for the time.
 * @param next Where the word takes the run.
 * @param woken The watch of the wait the word woke.
 * @returns The jump, with the end kept when it goes back to a wait.
 */
function keptEnd(
  ports: Pick<CardPorts, 'now'>,
  next: Merged,
  woken: z.infer<typeof PullWatch>,
): Merged {
  if (next.goto !== 'merge' && next.goto !== 'held') return next;
  const until = woken.until === undefined ? mergeEnd(ports) : endFrom(ports, woken.until);
  return new Jump(next.goto, { ...next.output, until });
}

/**
 * Tells everyone of a pull request once it is ready for review, and never while it is a draft, as `Announcement.decided` says: the first time, the card's opened comment, its move to review and the ready notice, each once a run; later, only the card's move to review again, where a CI repair or an answer may have moved it from. A change across repositories is announced only whole, by the run that planned it, as `standOf` reads its other members: once every one opened its pull request or ended declined, covered or merged, with one comment for all of them; a member that failed or whose pull request closed tells the card so in place of any review, as `stoppedChange` says; and while one is still on its way nothing is told. A part tells only the run that planned it, as `toldReady` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The drafted state.
 * @param now What the pull request is now.
 * @returns The state, marked announced once it was.
 */
async function announce(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  now: Marked,
): Promise<DraftedState> {
  if (!speaks(state)) return toldReady(ports, context, state, now);
  const first = state.unannounced === true;
  const members = await membersOf(ports, context, state);
  const stand = standOf(members);
  if (stand === 'stopped') {
    await stoppedChange(ports, context, state, members);
    return state;
  }
  if (first && stand === 'waiting') return state;
  const apart = apartOf(ports, members);
  const announcement = Announcement.decided(first, now, () => firstWords(state, members, apart));
  if (announcement === undefined) return state;
  await announced(ports, context, state, announcement);
  if (!first) return state;
  return { ...state, unannounced: false };
}

/**
 * Tells the run that planned a change across repositories that this part's pull request is ready for review, in place of the announcement a part never makes, once for each head Edgar would mark it ready on, though it stays a draft until that run marks every pull request of the change ready, as `heldForChange` says; once it is ready, the merge wait no longer listens for a ready mark.
 * @param ports The ports.
 * @param context The step's context, whose transaction the signal joins.
 * @param state The part's drafted state.
 * @param now What the pull request is now.
 * @returns The state, marked told once its pull request is ready.
 */
async function toldReady(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  now: Marked,
): Promise<DraftedState> {
  if (decisionOf(state) === 'ready')
    await ports.endPart(context, { ending: 'ready', reason: state.pull.url, head: state.head });
  return now === 'ready' && state.unannounced === true ? { ...state, unannounced: false } : state;
}

/**
 * Tells the card, in place of any review, that the change across repositories is not complete: how every repository stands, and for each member that failed or whose pull request closed, why, what fixes it and to retry its part from its page; the card waits, handed to the person who asked. The comment is one per run, so a later state rewrites it.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The drafted state of the run that planned the change.
 * @param members The other members.
 * @returns Nothing.
 */
async function stoppedChange(
  ports: Pick<CardPorts, 'owe' | 'now'>,
  context: LocalContext,
  state: DraftedState,
  members: readonly PartPull[],
): Promise<void> {
  const lines = changeLines(state, pullLink(state.project.repository, state.pull), members);
  await comment(
    ports,
    context,
    state,
    'parts_stopped',
    changeStoppedText(lines, stoppedOf(members)),
  );
  await moved(ports, context, state, 'waiting', 'requester');
}

/**
 * Settles whether anyone was told of the pull request of a state stored before Edgar kept it: told when a ready notice of the run was queued, or when Edgar last left the pull request ready, and otherwise nobody was, so a later ready announces it once; a state that says is kept.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @param last What Edgar last left the pull request, when it decided before this step.
 * @returns The state, saying whether it is unannounced.
 */
async function adopted(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  last: Marked | undefined,
): Promise<DraftedState> {
  if (state.unannounced !== undefined) return state;
  const told = last === 'ready' || (await ports.toldReady(context));
  return { ...state, unannounced: !told };
}

/**
 * Announces the pull request of a run that ended with it a draft nobody was told of, such as when CI stopped or the merge wait timed out, once a person marked it ready on the forge: the card's opened comment, its move to review and the ready notice, once, as `Announcement.decided` says; any other state or pull request announces nothing. A change across repositories is announced whole, as `announce` says: with every repository once each has its pull request, with the comment that it is not complete when a member failed or its pull request closed, and not at all while one is on its way.
 * @param ports The ports that owe the writes and queue the notice.
 * @param context The transaction the writes join, as the run's.
 * @param stored The run's newest stored state.
 * @param pull The pull request as the forge has it now.
 * @returns Whether it was announced.
 */
export async function announceEnded(
  ports: Pick<CardPorts, 'owe' | 'now' | 'notify' | 'partsNow'>,
  context: LocalContext,
  stored: unknown,
  pull: PullRequest,
): Promise<boolean> {
  const state = Drafted.safeParse(stored);
  if (!state.success || state.data.unannounced !== true || pull.state !== 'open') return false;
  const now = pull.draft ? 'draft' : 'ready';
  const members = now === 'ready' ? await membersOf(ports, context, state.data) : [];
  const stand = standOf(members);
  if (stand === 'stopped') await stoppedChange(ports, context, state.data, members);
  if (stand !== 'whole') return false;
  const announcement = Announcement.decided(true, now, () => firstWords(state.data, members));
  if (announcement === undefined) return false;
  await announced(ports, context, state.data, announcement);
  return true;
}

/**
 * What the first announcement says: the card's comment that the pull request is open, in words that fit what checked it, what CI said and how many images of the change it shows, or for a change across repositories the one comment that lists every repository with its pull request, as `changeOpenedText` says, and the ready notice with the project's notices whose paths the change touched.
 * @param state The drafted state.
 * @param members The other members of a change across repositories, none for a change in one.
 * @param apart The members whose pull requests are ready on their own, as `apartOf` says.
 * @returns The words.
 */
function firstWords(
  state: DraftedState,
  members: readonly PartPull[] = [],
  apart: readonly string[] = [],
): FirstWords {
  const link = pullLink(state.project.repository, state.pull);
  const behalf = state.input.item.requestedBy?.name;
  const images = (state.evidence ?? []).reduce(
    (count, entry) => count + ('images' in entry ? Object.keys(entry.images ?? {}).length : 0),
    0,
  );
  const pull = {
    repository: state.project.repository,
    number: state.pull.number,
    url: state.pull.url,
    title: pullTitle(state.plan),
  };
  const opened =
    members.length === 0
      ? openedText(link, ranOf(state), ciWord(state), behalf, images)
      : changeOpenedText(
          changeLines(state, link, members),
          addedOf(state),
          apart,
          ranOf(state),
          ciWord(state),
          behalf,
        );
  return {
    opened: [opened, ...outsideText(outsideFindings(state))].join('\n\n'),
    notice: pullsReady(state.input, state.plan, pull, touchedNotices(state)),
  };
}

/**
 * What CI said of the head, as the announcement words it: passed when every check passed with none excused, skipped or missing, unran when every CI check skipped, none for a repository with no CI, and otherwise shown on the pull request.
 * @param state The drafted state.
 * @returns Passed, shown, unran or none.
 */
function ciWord(state: DraftedState): 'passed' | 'shown' | 'none' | 'unran' {
  const { ready, stopped } = state.ci;
  if (ready?.basis === 'edgar_verify' && ready.baseFailing.length > 0) return 'shown';
  if (ready?.basis === 'edgar_verify' && (ready.checks ?? []).length > 0) return 'unran';
  const noCi =
    state.project.ci === 'none' ||
    ready?.basis === 'edgar_verify' ||
    stopped?.reason === 'unverified';
  if (noCi) return 'none';
  const clean =
    ready !== null &&
    stopped === null &&
    ready.flaky.length === 0 &&
    ready.baseFailing.length === 0 &&
    (ready.checks ?? []).every(ranCheck) &&
    (ready.unreported ?? []).length === 0;
  return clean ? 'passed' : 'shown';
}

/**
 * The project's notices whose paths the change touched in any review round.
 * @param state The drafted state.
 * @returns Each notice's text, in the project's order.
 */
function touchedNotices(state: DraftedState): readonly string[] {
  const changed = [...new Set(state.rounds.flatMap((round) => round.changedPaths))];
  return state.project.notices
    .filter((notice) => protectedPaths(state.slot.path, notice.paths, changed).length > 0)
    .map((notice) => notice.text);
}

/**
 * After the ready step: a pull request CI stopped tells the card why and ends the run, unless no check ran on it, neither Edgar's nor a CI's; a draft no check ran on, or one the verifier held for more than proof, as `decisionOf` says, tells the card in one line why it stays a draft, once for the change and once for each push a revision handed over, and nothing else; the card hears in one line when the decision on a new head changed a draft or ready a person had set; a ready one is announced as `Announcement.decided` says, once; then the merge wait gets its watch, so a person reviews and merges it, comments still revise it, and a person marking ready a draft nobody was told of announces it. A draft review left findings open on asks its one question, as `askHeld` says, and waits at the merge with it.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment or notice joins.
 * @param state The drafted state after the ready step.
 * @returns The watch, or the jump that ends the run.
 */
export async function watched(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
): Promise<
  Result<
    | z.infer<typeof PullWatch>
    | Jump<'ended', z.infer<typeof Halt>>
    | Jump<'held', z.infer<typeof PullWatch>>,
    CallFailure
  >
> {
  const link = pullLink(state.project.repository, state.pull);
  const { stopped } = state.ci;
  const outside = outsideText(outsideFindings(state));
  const drafts = stopped?.reason === 'unverified' || stopped?.reason === 'unproved';
  if (stopped !== null && !drafts && state.handed === undefined) {
    const checks = stopped.checks.join(', ') || 'none';
    const found = problem(errors, 'error_ci_stopped', { reason: stopped.reason, checks });
    const ended = await halted(ports, context, state, stoppedText(state, link, stopped), found);
    const watch = state.unannounced === true ? { watch: watchOf(state) } : {};
    return ok(new Jump('ended', { ...ended.output, ...watch }));
  }
  const { vetting } = state;
  const event = state.handed === undefined ? 'draft' : (`draft-${state.handed}` as const);
  if (stopped !== null)
    await comment(ports, context, state, event, stoppedText(state, link, stopped));
  else if (vetting.verdict === 'hold' && decisionOf(state) === 'draft')
    await comment(
      ports,
      context,
      state,
      event,
      [heldText(link, vetting.riskReason, vetting.question, heldHow(state)), ...outside].join(
        '\n\n',
      ),
    );
  if (state.overrode !== undefined)
    await comment(
      ports,
      context,
      state,
      `overrode-${state.handed ?? 0}` as const,
      overrodeText(link, state.overrode),
    );
  const kept = await adopted(ports, context, state, undefined);
  const told = await announce(ports, context, kept, kept.marked ?? decisionOf(kept));
  const stage = askedOn(told)?.stage;
  if (stage !== undefined) await moved(ports, context, told, stage);
  return ok(await rested(ports, context, told));
}

/**
 * The merge wait a decided pull request goes to, ending the merge wait's length from now: with its one question first for a held draft that owes it, as `owesQuestion` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param told The decided state.
 * @returns The watch, or the jump to the held draft's question.
 */
async function rested(
  ports: CardPorts,
  context: LocalContext,
  told: DraftedState,
): Promise<z.infer<typeof PullWatch> | Jump<'held', z.infer<typeof PullWatch>>> {
  const watch = { ...watchOf(told), until: mergeEnd(ports) };
  if (!owesQuestion(told, told.marked ?? decisionOf(told))) return watch;
  await askHeld(ports, context, told, false);
  return new Jump('held', heldWatch(ports, watch));
}

/**
 * What the card hears when CI stopped on the pull request: why, then each real defect the review found outside the change.
 * @param state The drafted state after the ready step.
 * @param link The pull request's link.
 * @param stopped Why CI stopped.
 * @returns The comment.
 */
function stoppedText(
  state: DraftedState,
  link: string,
  stopped: Parameters<typeof ciStoppedText>[1],
): string {
  const outside = outsideText(outsideFindings(state));
  return [ciStoppedText(link, stopped, ranOf(state).text), ...outside].join('\n\n');
}

/**
 * How a held pull request stands for the card's comment: opened as a draft, a draft still after a push a revision handed over, or ready on a forge that could not turn it back.
 * @param state The drafted state after the ready step.
 * @returns How it stands.
 */
function heldHow(state: DraftedState): 'opened' | 'kept' | 'ready' {
  if (state.marked === 'ready') return 'ready';
  return state.handed === undefined ? 'opened' : 'kept';
}

/**
 * Reads the state the merge wait, or a held draft's question, rests on: the watch step's, marked announced once the pull request was announced since, as the wait's watch tells when it no longer asks to hear a person mark it ready, so no later decision announces it again; a watch kept before it said so settles it as `adopted` does.
 * @param ports The ports.
 * @param context The step's context.
 * @param from The wait the run rested in: the merge wait, or a held draft's question.
 * @returns The state, or the failure.
 */
async function resting(
  ports: CardPorts,
  context: LocalContext,
  from: 'merge' | 'held',
): Promise<Result<DraftedState, CallFailure>> {
  const state = await carried(ports, context, 'watch', Drafted);
  if (!state.ok) return state;
  const watch = await carried(ports, context, from, PullWatch);
  if (!watch.ok) return watch;
  const { announce: listens } = watch.value;
  if (listens === false) return ok({ ...state.value, unannounced: false });
  if (listens === true) return state;
  return ok(
    await adopted(ports, context, state.value, state.value.marked ?? decisionOf(state.value)),
  );
}

/**
 * Follows a word that leaves the pull request open: a push handed over for its pull request goes to a checkout of the branch's head, CI and a fresh decision on it, unless Edgar already decided on that head and the push's verdict adds no hold, and one for another pull request goes back to the wait; a conflict with its base goes to the catch-up, counted in the state; a person marking ready a draft nobody was told of announces it, as `Announcement.decided` says, and goes back to the wait.
 * @param ports The ports.
 * @param context The step's context, whose transaction the announcement joins.
 * @param state The state the wait rests on.
 * @param word What the merge wait received.
 * @returns The jump.
 */
async function reopened(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  word: z.infer<typeof PullConflict> | z.infer<typeof PullPushed> | z.infer<typeof PullReadied>,
): Promise<
  Jump<'catch-up-merge' | 'pushed-slot', DraftedState> | Jump<'merge', z.infer<typeof PullWatch>>
> {
  switch (word.state) {
    case 'pushed':
      return takes(state, word)
        ? new Jump('pushed-slot', handedOver(ports, state, word))
        : new Jump('merge', watchOf(state));
    case 'conflicting': {
      const counted = { ...state.catchUp, count: state.catchUp.count + 1 };
      return new Jump('catch-up-merge', { ...state, catchUp: counted });
    }
    case 'ready':
      return new Jump('merge', watchOf(await announce(ports, context, state, 'ready')));
    default:
      word satisfies never;
      throw new Error('unreachable');
  }
}

/** The forge's word, or a push handed over, that ends the merge wait or a held draft's question. */
type PullWord =
  | z.infer<typeof PullClosed>
  | z.infer<typeof PullConflict>
  | z.infer<typeof PullPushed>
  | z.infer<typeof PullReadied>
  | z.infer<typeof PullPartEnded>
  | z.infer<typeof PullHeld>;

/** Where a word on the pull request takes the run. */
type Merged =
  | Jump<'deploy', z.infer<typeof DeployWatch>>
  | Jump<'parts-wait', z.infer<typeof PartsMerging>>
  | Jump<'ended', z.infer<typeof PullClosed> | z.infer<typeof Halt>>
  | Jump<'catch-up-merge' | 'pushed-slot' | 'ready', DraftedState>
  | Jump<'merge' | 'held', z.infer<typeof PullWatch>>;

/**
 * Follows a word on a draft: the reminder of a held draft's question reminds once, in its thread, and waits with the question again, with no reminder left, unless the pull request is no longer a draft, which goes back to the merge wait; a draft a watch from before held drafts asked about asks its one question now when it owes one, as `owesQuestion` says, and otherwise goes back to the merge wait, with a watch that sends no such word again.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The state the wait rests on.
 * @param word The word.
 * @returns The jump to the question's wait or the merge wait.
 */
async function heldOn(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  word: z.infer<typeof PullHeld>,
): Promise<Jump<'merge' | 'held', z.infer<typeof PullWatch>>> {
  const watch = watchOf(state);
  if (word.state === 'remind') {
    if (word.draft !== true) return new Jump('merge', watch);
    await askHeld(ports, context, state, true);
    return new Jump('held', watch);
  }
  if (!owesQuestion(state, 'draft')) return new Jump('merge', watch);
  await askHeld(ports, context, state, false);
  return new Jump('held', heldWatch(ports, watch));
}

/**
 * Follows what ends a held draft's question: checked, mark it ready, asks the ready step to mark it ready, which lifts what holds it on this head, then announces it as `Announcement.decided` says and waits for the merge; close it asks the ready step to close it, and the merge wait hears the close; a person's note beside either is kept as an instruction. A word on the pull request goes on as `merged` says.
 * @param ports The ports.
 * @param context The step's context, whose writes join its transaction.
 * @param word The answer or the word.
 * @returns The jump, or the failure.
 */
export async function heldHeard(
  ports: CardPorts,
  context: LocalContext,
  word: z.infer<typeof HeldAnswer> | PullWord,
): Promise<Result<Merged, CallFailure>> {
  if (!('answer' in word)) return merged(ports, context, word, 'held');
  const state = await resting(ports, context, 'held');
  if (!state.ok) return state;
  const asks =
    word.answer === 'mark_ready'
      ? { mark: 'ready' as const, checked: true as const }
      : { close: true as const };
  const asked = { ...heard(state.value, word.text), asks: { ...asks, head: state.value.head } };
  return ok(new Jump('ready', asked));
}

/**
 * Tells the card the forge's word: merged, which moves the card on as `mergedChange` says once nothing else of the change is left to merge, and otherwise, for the run that planned a change across repositories, waits for the other members to merge, as `partsMerged` says; or closed without a merge, which tells the card, with the other pull requests of a change across repositories left as they are, as `partsLeftOf` says, and moves it to waiting, handed to the person who asked for the run, and hands the problem to the last step. A part tells the run that planned its change that it merged. A word that leaves the pull request open goes on as `reopened` says, a word on a draft as `heldOn` says, and another member of the change that told the run something as `partEndedOn` says; a push or such a word heard at a held draft's question that goes back to the merge wait keeps the question's reminder, as `reminding` says, and a jump back to either wait keeps the end of the wait the word woke, as `keptEnd` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param closed What the merge wait received.
 * @param from The wait the run rested in: the merge wait, or a held draft's question.
 * @returns The jump to the deploy wait, to the wait for the other members, to the last step with the merge or the halt, to the catch-up, to the handed-over push or back to the wait, or the failure.
 */
export async function merged(
  ports: CardPorts,
  context: LocalContext,
  closed: PullWord,
  from: 'merge' | 'held' = 'merge',
): Promise<Result<Merged, CallFailure>> {
  const state = await resting(ports, context, from);
  if (!state.ok) return state;
  const woken = await carried(ports, context, from, PullWatch);
  if (!woken.ok) return woken;
  const next = await routed(ports, context, state.value, closed);
  const reminds = from === 'held' && (closed.state === 'part_ended' || closed.state === 'pushed');
  return ok(keptEnd(ports, reminds ? reminding(next, woken.value) : next, woken.value));
}

/**
 * Where the forge's word takes the run, as `merged` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The state the wait rests on.
 * @param closed What the wait received.
 * @returns The jump.
 */
async function routed(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  closed: PullWord,
): Promise<Merged> {
  if (closed.state === 'draft' || closed.state === 'remind')
    return heldOn(ports, context, state, closed);
  if (closed.state === 'part_ended') return partEndedOn(ports, context, state, closed);
  if (closed.state === 'pushed' || closed.state === 'conflicting' || closed.state === 'ready')
    return reopened(ports, context, state, closed);
  if (closed.state !== 'merged') {
    const link = pullLink(state.project.repository, closed);
    const left = await partsLeftOf(ports, context, state);
    await comment(ports, context, state, closed.state, `${closedText(link, closed.state)}${left}`);
    await moved(ports, context, state, 'waiting', 'requester');
    return new Jump('ended', {
      halt: problem(errors, 'error_pull_closed', { number: closed.number }),
    });
  }
  if (!speaks(state)) await ports.endPart(context, { ending: 'merged', reason: closed.url });
  const members = await membersOf(ports, context, state);
  if (!mergedAll(members)) return new Jump('parts-wait', { closed, polls: 0 });
  return mergedChange(ports, context, state, closed, members);
}

/**
 * Keeps a held draft's one reminder on a jump back to the merge wait, so the run still reminds the person of the question it asked.
 * @param next Where the word takes the run.
 * @param woken The held draft's watch.
 * @returns The jump, with the question's reminder when it goes back to the merge wait.
 */
function reminding(next: Merged, woken: z.infer<typeof PullWatch>): Merged {
  const { remindAt } = woken;
  if (next.goto !== 'merge' || remindAt === undefined) return next;
  return new Jump('merge', { ...next.output, remindAt });
}

/**
 * Tells the card once nothing of the change is left to merge: one comment, listing every pull request of a change across repositories, the move to testing, and the wait for the fix to run when the project names its releases and the forge named the merge commit, or else the move to done, since nothing would ever move it on, and the last step.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The drafted state.
 * @param closed The forge's word on the run's own merged pull request.
 * @param members The other members of a change across repositories, none for a change in one.
 * @returns The jump to the deploy wait or to the last step.
 */
async function mergedChange(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  closed: z.infer<typeof PullClosed>,
  members: readonly PartPull[],
): Promise<
  Jump<'deploy', z.infer<typeof DeployWatch>> | Jump<'ended', z.infer<typeof PullClosed>>
> {
  const link = pullLink(state.project.repository, closed);
  const text =
    members.length === 0
      ? closedText(link, 'merged')
      : changeMergedText(changeLines(state, link, members));
  await comment(ports, context, state, 'merged', text);
  const watch = deployWatchOf(ports, state, closed);
  await moved(ports, context, state, 'testing');
  if (watch === undefined) await moved(ports, context, state, 'done');
  return watch === undefined ? new Jump('ended', closed) : new Jump('deploy', watch);
}

/** How many times the run that planned a change across repositories reads whether the other members merged before it ends with its own merge, as long as the merge wait lasts. */
const partsPolls = Math.ceil(mergeWaitSeconds / partsPollSeconds);

/**
 * After the run that planned a change across repositories merged its own pull request first, reads how the other members stand: once nothing is left to merge the card moves on as `mergedChange` says; a member that failed or whose pull request closed tells the card as `stoppedChange` says, and the reads go on, so a retried part that merges still completes the card; otherwise it waits again, until the merge wait's length has passed, when the run ends with its own merge and the card stays as it is.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @returns The jump to the deploy wait, to the last step or back to the wait, or the failure.
 */
export async function partsMerged(
  ports: CardPorts,
  context: LocalContext,
): Promise<
  Result<
    | Jump<'deploy', z.infer<typeof DeployWatch>>
    | Jump<'ended', z.infer<typeof PullClosed>>
    | Jump<'parts-wait', z.infer<typeof PartsMerging>>,
    CallFailure
  >
> {
  const waited = await carried(ports, context, 'parts-wait', PartsMerging);
  if (!waited.ok) return waited;
  const merge = await resting(ports, context, 'merge');
  const state = merge.ok ? merge : await resting(ports, context, 'held');
  if (!state.ok) return state;
  const members = await membersOf(ports, context, state.value);
  if (mergedAll(members))
    return ok(await mergedChange(ports, context, state.value, waited.value.closed, members));
  if (standOf(members) === 'stopped') await stoppedChange(ports, context, state.value, members);
  const polls = waited.value.polls + 1;
  if (polls >= partsPolls) return ok(new Jump('ended', waited.value.closed));
  return ok(new Jump('parts-wait', { ...waited.value, polls }));
}

/**
 * Judges a resting pull request again once another member of its change told the run something: the endings are taken, how every member stands is read, and a member declined holds the change, as partHeld says, before ready writes the body again and marks the pull request as Edgar decides, under the rule a person's mark keeps on the head Edgar last decided on; the card hears each decline that is a premise of its own once, with what Edgar does with the pull request; any other word goes back to the wait once the run that planned the change told the card what the change's state now is, as `announce` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction takes the endings and joins the comments.
 * @param state The state the wait rests on.
 * @param word The merge wait's word, with the head and draft mark the forge read.
 * @returns The jump to ready, or back to the wait.
 */
async function partEndedOn(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
  word: z.infer<typeof PullPartEnded>,
): Promise<Jump<'ready', DraftedState> | Jump<'merge', z.infer<typeof PullWatch>>> {
  const { heard, state: read } = await withOutcomes(ports, context, state);
  const next = { ...read, vetting: partHeld(read.vetting, read) };
  const premises = heard.filter(isPremise);
  if (premises.length === 0 || next.vetting.partEndings === undefined) {
    const now = word.draft === undefined ? (state.marked ?? decisionOf(state)) : markOf(word.draft);
    if (now === 'draft' && decisionOf(next) === 'ready' && (await releasable(ports, context, next)))
      return new Jump('ready', next);
    return new Jump('merge', watchOf(await announce(ports, context, state, now)));
  }
  const done = partMarkText(ports, next, word);
  for (const ended of premises) {
    const event: `part_ended_${string}` = `part_ended_${ended.run}`;
    await comment(ports, context, next, event, partEndedText(ended, done));
  }
  return new Jump('ready', next);
}

/**
 * Tells whether the run that planned a change across repositories may now mark every pull request of it ready: every other member is ready, as `readyAll` says.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state.
 * @returns True when it may.
 */
async function releasable(
  ports: CardPorts,
  context: LocalContext,
  state: DraftedState,
): Promise<boolean> {
  const members = await membersOf(ports, context, state);
  return members.length > 0 && readyAll(members);
}

/**
 * Reads a draft mark as Edgar's marks name it.
 * @param draft Whether the pull request is a draft.
 * @returns The mark.
 */
function markOf(draft: boolean): Marked {
  return draft ? 'draft' : 'ready';
}

/**
 * Says what ready will do with a pull request held by its parts, as the forge last showed it: kept a draft, turned back into one, left ready for a person who marked it so on the head Edgar decided on, or left ready where the forge cannot turn it back.
 * @param ports The ports.
 * @param state The held state.
 * @param word The merge wait's word, with the head and draft mark the forge read.
 * @returns The clause.
 */
function partMarkText(
  ports: CardPorts,
  state: DraftedState,
  word: z.infer<typeof PullPartEnded>,
): string {
  const marks = marksOf(state, {
    draft: word.draft ?? state.marked === 'draft',
    headSha: word.head,
  });
  if (marks.left !== undefined) return 'a person marked it ready on this head, so I left it ready';
  if (marks.now === 'draft') return 'I kept the pull request a draft';
  if (marks.decided === 'ready') return 'I left it ready, as a person asked';
  const forge = forgeOf(ports, state.project.mount);
  if (forge.ok && forge.value.toDraft === undefined)
    return 'this forge cannot turn it back into a draft, so it stays ready';
  return 'I turned the pull request back into a draft';
}

/**
 * Merges the base branch's head into a checkout of the pull request's head as the forge has them now, never a rebase, for a pull request that conflicts with its base; the checkout's commit becomes that base, so the change and its push read against it. A branch that is gone ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The drafted state of the ready pull request.
 * @param signal Stops the calls.
 * @returns The state with the head, the checkout and the catch-up under way, or the failure.
 */
export async function behind(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const { repository, defaultBranch } = state.project;
  const head = await forge.value.head(repository, state.branch, signal);
  if (!head.ok) return head;
  const base = await forge.value.head(repository, defaultBranch, signal);
  if (!base.ok) return base;
  if (head.value === undefined || base.value === undefined) {
    const branch = head.value === undefined ? state.branch : defaultBranch;
    return err(stop(problem(errors, 'error_base_missing', { repository, branch })));
  }
  const commits = { head: head.value, base: base.value };
  const made = await ports.merge(context, repository, commits, signal);
  if (!made.ok) return made;
  const { path, conflicts } = made.value;
  const catchUp = {
    ...state.catchUp,
    merging: base.value,
    conflicts: [...conflicts],
    failure: null,
  };
  return ok({ ...state, head: head.value, slot: { path, base: base.value }, catchUp });
}

/** The halts that end a run cancelled, not failed: a card Edgar would not work, a card a person decided needs no change, an outside author's card it only answered, and a change another open run already makes. */
const declinedCodes: ReadonlySet<string> = new Set([
  'error_flow_declined',
  'error_flow_followed',
  'error_flow_decided',
  'error_flow_read_only',
  'error_change_covered',
]);

/** What ends a run succeeded: the forge's word, the review handed on, the move, or the change a replay's verifier read. */
type Done =
  | z.infer<typeof PullClosed>
  | z.infer<typeof Handed>
  | z.infer<typeof Moved>
  | z.infer<typeof Vetted>;

/**
 * The last step: a merged pull request, a card whose review Edgar asked for, a finding moved to another project, and a replay the verifier read, end the run succeeded, a card triage or the planner declined, a card a person decided needs no change, an outside author's card answered read-only, or a change another open run already makes, ends it cancelled with the reason, and any other halt ends it with its problem after its comment was owed.
 * @param outcome The forge's word, the review handed on, the move, the replay's vetted change, or the halt an earlier step handed on.
 * @returns The forge's word, the review's link, the move or the vetted change, the cancel, or the stop.
 */
export function ended(outcome: Done | z.infer<typeof Halt>): Result<Done | Cancel, CallFailure> {
  if (!('halt' in outcome)) return ok(outcome);
  if (declinedCodes.has(outcome.halt.code)) return ok(new Cancel(outcome.halt));
  return err(stop(outcome.halt));
}

/** The order of the verifier's risks, lowest first. */
const risks = ['low', 'medium', 'high'] as const;

/**
 * Joins the verdict the run keeps with a revision's verdict on what it pushed, so neither is lost: a hold from either side holds, with its reason, question and recommendation, the higher risk wins, and what no check proved and the checks only a person can run are each listed once from both, the revision's first.
 * @param kept The run's verdict.
 * @param pushed The revision's verdict.
 * @returns The joined verdict.
 */
function joined(
  kept: DraftedState['vetting'],
  pushed: DraftedState['vetting'],
): DraftedState['vetting'] {
  const holding = pushed.verdict === 'hold' ? pushed : kept.verdict === 'hold' ? kept : undefined;
  const higher = risks.indexOf(pushed.risk) >= risks.indexOf(kept.risk) ? pushed : kept;
  const reason = holding ?? higher;
  const all = [...pushed.untested, ...kept.untested];
  const untested = all
    .filter((entry, index) => all.findIndex((other) => other.what === entry.what) === index)
    .slice(0, 50);
  const { question, recommendation } = holding ?? {};
  const leftOpen = pushed.leftOpen ?? kept.leftOpen;
  const checks = [...(pushed.personChecks ?? []), ...(kept.personChecks ?? [])];
  const personChecks = [...new Set(checks)].slice(0, 50);
  return {
    untested,
    risk: higher.risk,
    riskReason: reason.riskReason,
    verdict: holding === undefined ? 'ship' : 'hold',
    ...(kept.changed === undefined ? {} : { changed: kept.changed }),
    ...(question === undefined ? {} : { question }),
    ...(recommendation === undefined ? {} : { recommendation }),
    ...(leftOpen === undefined ? {} : { leftOpen }),
    ...(holding?.unjudged === true ? { unjudged: true } : {}),
    ...(personChecks.length === 0 ? {} : { personChecks }),
  };
}

/**
 * Tells whether a handed-over push needs a fresh decision: it is for this run's pull request, and either on a head Edgar has not decided on yet or carrying a hold, so a push already checked out and decided, as a later push reslotted to, runs no second cycle.
 * @param state The drafted state the merge wait kept.
 * @param pushed What was handed over.
 * @returns True when the run checks out the push and decides on it.
 */
function takes(state: DraftedState, pushed: z.infer<typeof PullPushed>): boolean {
  if (pushed.number !== state.pull.number || pushed.repository !== state.project.repository)
    return false;
  const decided = pushed.head === state.head && state.markedAt === state.head;
  return !decided || pushed.vetting.verdict === 'hold' || pushed.asks !== undefined;
}

/**
 * Takes a push a revision or a review handed over: the run goes on at the pushed head, with the revision's review rounds kept for the second look, CI waited for afresh, and for a while for each check the head before reported, the verdicts joined, what Edgar's own checks ran on the pushed tree, or that none did, so every later word about what ran describes that head, the CI repairs and catch-ups counted afresh, so the push gets its own, what Edgar last left the pull request as, which a state from before it kept that is read from its decision, so a person's change since is seen, and no judgment with CI yet on that head.
 * @param ports The ports, for the time.
 * @param state The drafted state the merge wait kept.
 * @param pushed What the revision handed over.
 * @returns The state for a checkout of the new head.
 */
function handedOver(
  ports: CardPorts,
  state: DraftedState,
  pushed: z.infer<typeof PullPushed>,
): DraftedState {
  const {
    revetted: _revetted,
    unchecked: _unchecked,
    overrode: _overrode,
    asks: _asks,
    ...kept
  } = state;
  return {
    ...kept,
    ...(pushed.asks === undefined ? {} : { asks: { ...pushed.asks, head: pushed.head } }),
    head: pushed.head,
    ci: fresh(ports, state.ci),
    vetting: joined(state.vetting, pushed.vetting),
    verify: pushed.verify ?? noneRan,
    ...(pushed.verify === undefined ? { unchecked: true } : {}),
    repairs: 0,
    catchUp: { ...state.catchUp, count: 0 },
    marked: state.marked ?? decisionOf(state),
    handed: (state.handed ?? 0) + 1,
    ...roundsHanded(state, pushed),
  };
}

/**
 * The review rounds of revisions a drafted state keeps once a push is handed over: those kept before, then the push's, numbered after every earlier round, the newest kept; a push that handed none over changes nothing.
 * @param state The drafted state the merge wait kept.
 * @param pushed What the revision handed over.
 * @returns The rounds to keep, or nothing new.
 */
function roundsHanded(
  state: DraftedState,
  pushed: z.infer<typeof PullPushed>,
): Pick<DraftedState, 'handedRounds'> {
  const added = pushed.rounds ?? [];
  if (added.length === 0) return {};
  const last = Math.max(0, ...everyRound(state).map((round) => round.round));
  const numbered = added.map((round, index) => ({ ...round, round: last + index + 1 }));
  return { handedRounds: [...(state.handedRounds ?? []), ...numbered].slice(-handedRoundLimit) };
}

/** What Edgar's own checks ran on a head pushed with none of them run on it. */
const noneRan: DraftedState['verify'] = { verdict: 'no_checks', checks: [] };

/**
 * Puts the run's checkout exactly at the pushed head, which holds the push handed over and any later one, so CI, the verifier and a CI repair all work on that head; a later push nobody judged holds the change for a person. A head that came with no check of Edgar's run on it gets the project's checks here. The commit the change is read against stays. A pull request merged or closed meanwhile goes back to the merge wait with no kept end, since its watcher hears it at once; a branch that is gone ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The state after the hand-over.
 * @param signal Stops the calls.
 * @returns The state at the pushed head in the checkout, or the failure.
 */
export async function reslotted(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState | z.infer<typeof PullWatch>, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const { repository } = state.project;
  const pull = await forge.value.pull(repository, state.pull.number, signal);
  if (!pull.ok) return pull;
  if (pull.value.state !== 'open') return ok(watchOf(state));
  const head = await pushedHead(forge.value, state, signal);
  if (!head.ok) return head;
  const path = await ports.place(context, repository, head.value, signal);
  if (!path.ok) return path;
  const at = { ...state, head: head.value, slot: { path: path.value, base: state.slot.base } };
  const moved = head.value === state.head ? at : heldUnjudged(at);
  return moved.unchecked === true ? checkedHead(ports, context, moved, signal) : ok(moved);
}

/**
 * The head a handed-over push is checked out at: the head it recorded, or the head the branch has now when that holds the recorded one, as a later push does. A branch head the recorded one holds, as a read the forge served before the push reached it, never takes the run back to an older head, and neither does a forge that cannot compare commits. A branch head that neither holds nor is held by the recorded one means the branch was rewritten, as by a force push: the run goes on at the branch's head, which `reslotted` holds as unjudged, and never at a commit the branch no longer has.
 * @param forge The forge.
 * @param state The state after the hand-over, at the recorded head.
 * @param signal Stops the reads.
 * @returns The head, or the failure; a branch that is gone ends the run.
 */
async function pushedHead(
  forge: Forge,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<string, CallFailure>> {
  const { repository } = state.project;
  const read = await forge.head(repository, state.branch, signal);
  if (!read.ok) return read;
  if (read.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: state.branch })));
  if (read.value === state.head || forge.contains === undefined) return ok(state.head);
  const later = await forge.contains(repository, state.head, read.value, signal);
  if (!later.ok) return later;
  if (later.value) return ok(read.value);
  const stale = await forge.contains(repository, read.value, state.head, signal);
  if (!stale.ok) return stale;
  return ok(stale.value ? state.head : read.value);
}

/**
 * Runs the project's checks on a handed-over head that came with none of Edgar's run on it, as a review's push or a later push nobody judged, so every word about what ran is true of that head and, with no CI, the verifier's second look can read them; a refusal keeps the head unchecked and held.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The state at the unchecked head.
 * @param signal Stops the checks.
 * @returns The state with what the checks ran, or the failure.
 */
async function checkedHead(
  ports: CardPorts,
  context: StepContext,
  state: DraftedState,
  signal: AbortSignal,
): Promise<Result<DraftedState, CallFailure>> {
  const ran = await verified(ports, context, state, signal);
  if (!ran.ok) return ran;
  if ('refusal' in ran.value) return ok(state);
  const { unchecked: _unchecked, ...checked } = state;
  return ok({ ...checked, verify: ran.value.verify });
}
