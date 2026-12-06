import {
  err,
  ok,
  problem,
  protectedPaths,
  recordedPaths,
  runBranchPrefix,
  untrusted,
  type CallFailure,
  type CommitFile,
  type CommitRequest,
  type Forge,
  type Result,
  type UntrustedText,
} from '@edgar/core';
import {
  Jump,
  namedCard,
  type CardNaming,
  type LocalContext,
  type StepContext,
} from '@edgar/engine';
import type { z } from 'zod';
import { errors } from '../error';
import { pullText, pullTitle, type CardReference, type CiState, type Pictured } from './body';
import { heldBecause, pullsLimitedText, ranOf } from '../shared/messages';
import { partsOf } from './parts';
import type { CardPorts, PartPull, SlotFacts } from '../shared/ports';
import { current, teamOnly } from './guards';
import { halted } from './tracker';
import { firstShown } from './collect';
import { carried } from '../shared/reply';
import {
  Branched,
  Committed,
  Drafted,
  keptNames,
  noCatchUp,
  stop,
  type Halt,
  type ProjectFacts,
  type Reviewed,
  type RunInput,
  type Stop,
  type Vetted,
} from '../shared/state';

/**
 * Finds the project's forge.
 * @param ports The ports.
 * @param mount The forge's mount id.
 * @returns The forge, or a stop when none is mounted there.
 */
export function forgeOf(ports: Pick<CardPorts, 'forges'>, mount: string): Result<Forge, Stop> {
  const forge = ports.forges.get(mount);
  return forge === undefined
    ? err(stop(problem(errors, 'error_forge_unknown', { mount })))
    : ok(forge);
}

/**
 * The branch a run pushes to; one per run, so nothing else moves it.
 * @param context The step's context.
 * @returns The run branch prefix and the run id.
 */
function branchOf(context: StepContext): string {
  return `${runBranchPrefix}${context.runId}`;
}

/**
 * The issue a run's card is, when it is an issue of the repository the pull request goes to, so the merge closes it.
 * shortcut: matches the forge's `/<repository>/issues/<number>` path, as GitHub's feeder writes it; a forge with another issue path gets no "Closes" line until its feeder says which issue a card is.
 * @param url The card's address.
 * @param repository The pull request's repository.
 * @returns The issue number, or null.
 */
function closesOf(url: string, repository: string): number | null {
  const path = URL.parse(url)?.pathname ?? '';
  const match = /^\/(.+)\/issues\/(\d+)$/.exec(path);
  if (match === null || match[1]?.toLowerCase() !== repository.toLowerCase()) return null;
  return Number(match[2]);
}

/**
 * The card the pull request names, the one place its key and address come from: none when the project's repository is public; its key when the project says the repository is private, and its address too once the forge agreed when the pull request opened, so the title carries the key from the start and the update after CI adds the link; the run's own card is named as the engine's `namedCard` names it for text kept inside, since only a private repository shows it, so the card filed for a machine-written item stands in for the item, and a machine-written item not filed yet has neither key nor address.
 * @param state A vetted state, with its pull request once one is open.
 * @param naming How the run names its cards.
 * @returns The card, or undefined.
 */
function cardReference(
  state: z.infer<typeof Vetted> & { readonly pull?: { readonly private: boolean } },
  naming: CardNaming,
): CardReference | undefined {
  if (!state.project.private) return undefined;
  const { key, url } = namedCard(naming, state.input.item, 'internal');
  return { key, url: state.pull?.private === true ? (url ?? null) : null };
}

/**
 * The other cards of the run's batch the pull request also fixes, each by its title and the link the engine's `namedCard` lets it show in text posted to the pull request's forge: a person's card by its own link when it lives on that forge's mount, and otherwise none, as for a machine finding, which has no filed card of its own.
 * @param state A vetted state.
 * @param naming How the run names its cards.
 * @returns The cards.
 */
function alsoFixesOf(
  state: z.infer<typeof Vetted>,
  naming: CardNaming,
): readonly { readonly title: UntrustedText; readonly url?: string }[] {
  const riders = { ...naming, filed: undefined };
  return state.input.riders.map((rider) => {
    const { url } = namedCard(riders, rider, { mount: state.project.mount });
    return { title: untrusted(rider.title), ...(url === undefined ? {} : { url }) };
  });
}

/**
 * Says that Edgar left a person's draft or ready as it is, and what it decided instead.
 * @param decided Edgar's decision.
 * @returns The sentence.
 */
function leftText(decided: 'draft' | 'ready'): string {
  return decided === 'ready'
    ? 'A person made this pull request a draft after my last decision, so I left it as it is; my checks and review would mark it ready for review.'
    : 'A person marked this pull request ready for review after my last decision, so I left it as it is; I would keep it a draft for the reason above.';
}

/** A vetted state, with its pull request once one is open, and its head with the heads its pictures show once committed. */
type Texted = z.infer<typeof Vetted> & {
  readonly pull?: { readonly private: boolean };
  readonly head?: string;
  readonly shown?: string;
  readonly pictured?: string;
};

/**
 * The heads the body's pictures are told against: the pull request's head, the newest head they are known to show, and the head the first ones were taken at.
 * @param state The state.
 * @returns The field, none before a commit.
 */
function picturedOf(state: Texted): { readonly pictured?: Pictured } {
  const { head, shown, pictured } = state;
  return head === undefined ? {} : { pictured: { head, shown, first: pictured } };
}

/**
 * The title and body of the run's pull request; what changed is the verifier's account of the diff, or the plan's summary when it gave none; the body gives why it stays a draft when the verifier held it, the analyst's cause, or else triage's reason, the verifier's risk, the CI as it stands, what the verifier found untested, the checks only a person can run, the other pull requests closed or open that make the same change or change some of the same lines, and the card's link when the project says its repository is private and the forge agreed when the pull request opened, so the body opened with has no link and the update after CI adds it.
 * @param state A vetted state, with its pull request once one is open, and its head with the newest head its pictures show once committed.
 * @param ports The run limits, with the diff lines past which the body calls the change large, and the address the body links kept images under.
 * @param ci The CI as the body reports it.
 * @param pulls The pull requests the other parts of a change across repositories opened so far, none before they are read.
 * @param naming How the run names its cards: the card filed for its machine-written item, which the title and body name in place of the item, and whether a machine wrote its items.
 * @param left Edgar's decision, when a person set the pull request otherwise since Edgar's last one, which the body then states.
 * @returns The title and body.
 */
export function textOf(
  state: Texted,
  ports: Pick<CardPorts, 'limits' | 'publicAddress'>,
  ci: CiState,
  pulls: readonly PartPull[],
  naming: CardNaming,
  left?: 'draft' | 'ready',
): {
  readonly title: string;
  readonly body: string;
} {
  const checks = state.verify.checks.map((check) => ({ ...check, problem: undefined }));
  const summary = state.vetting.changed ?? state.plan.summary;
  return pullText({
    plan: { ...state.plan, summary },
    cardTitle: untrusted(state.input.item.title),
    verify: { verdict: state.verify.verdict, checks },
    ci,
    ran: ranOf(state),
    test: state.test,
    proof: state.proof,
    ...reviewOf(state),
    untested: state.vetting.untested,
    closes: closesOf(state.input.item.url, state.project.repository),
    alsoFixes: alsoFixesOf(state, naming),
    largeDiffLines: ports.limits.largeDiffLines,
    notes: state.work.notes,
    proofSkipped: state.work.proofSkipped,
    cause: state.analysis?.cause ?? state.reason,
    vetting: state.vetting,
    card: cardReference(state, naming),
    parts: partsOf(state, pulls),
    evidence: state.evidence ?? [],
    publicAddress: ports.publicAddress,
    ...picturedOf(state),
    decisions: state.decisions ?? [],
    left: left === undefined ? null : leftText(left),
    ...(state.landed?.state === 'closed' ? { reopens: state.landed.url } : {}),
    ...(state.touched === undefined ? {} : { touched: state.touched.url }),
    ...(state.rebased === undefined ? {} : { rebased: state.rebased.url }),
    near: (state.waiting?.near ?? []).flatMap((change) =>
      change.url === undefined ? [] : [{ title: untrusted(change.title), url: change.url }],
    ),
    held:
      state.vetting.verdict === 'hold'
        ? `I chose to open this as a draft ${heldBecause(state.vetting.riskReason, state.vetting.question)}`
        : null,
  });
}

/**
 * What the review rounds of a run were, and whether its project turns review off, as the body's review fold and the review comment both read them.
 * @param state Any state with the rounds and the project.
 * @returns The rounds and whether review is off.
 */
export function reviewOf(state: Pick<z.infer<typeof Vetted>, 'rounds' | 'project'>): {
  readonly rounds: z.infer<typeof Vetted>['rounds'];
  readonly reviewOff: boolean;
} {
  return { rounds: state.rounds, reviewOff: state.project.stages.review?.enabled === false };
}

/**
 * Creates the run's branch at the base commit, after checking the author and the frozen inputs.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The vetted state.
 * @param signal Stops the call.
 * @returns The state with the branch, or the failure.
 */
export async function branched(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Vetted>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Branched>, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const project = await current(ports, context, state);
  if (!project.ok) return project;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const branch = branchOf(context);
  const made = await forge.value.branch(state.project.repository, branch, state.slot.base, signal);
  return made.ok ? ok({ ...state, branch }) : made;
}

/**
 * Looks up a branch call whose answer was lost: the branch exists, or it does not.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the read.
 * @returns The state with the branch, absent, or the failure.
 */
export async function branchFound(
  ports: CardPorts,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Branched> | 'absent', CallFailure>> {
  const state = await carried(ports, context, context.step, Branched.omit({ branch: true }));
  if (!state.ok) return state;
  const forge = forgeOf(ports, state.value.project.mount);
  if (!forge.ok) return forge;
  const branch = branchOf(context);
  const head = await forge.value.head(state.value.project.repository, branch, signal);
  if (!head.ok) return head;
  return head.value === undefined ? ok('absent') : ok({ ...state.value, branch });
}

/**
 * Lists the protected paths the change touched in any review round, since each round's commit is pushed, which the question before the pull request puts to a person.
 * @param state A reviewed state.
 * @returns The touched paths, relative to the checkout.
 */
export function touchedProtected(
  state: Pick<z.infer<typeof Reviewed>, 'slot' | 'project' | 'rounds'>,
): readonly string[] {
  const changed = new Set(state.rounds.flatMap((round) => round.changedPaths));
  return protectedPaths(state.slot.path, state.project.protected, [...changed]);
}

/** What a push to a branch needs: who asked, the project, the checkout and the branch. */
export interface PushTarget {
  readonly input: { readonly trust: RunInput['trust'] };
  readonly project: ProjectFacts;
  readonly slot: SlotFacts;
  readonly branch: string;
  /** The commit the branch is at once the run pushed to it, for a later push; the checkout's commit without it. */
  readonly onto?: string;
  /** The protected paths a person was shown at the question before the pull request and let through; a push refuses every other protected path it touches. */
  readonly cleared?: readonly string[];
  /** The base commit a merge commit merges into the branch, its second parent; the checkout's commit is that base then, so the files are the change against it. */
  readonly merge?: string;
  /** The paths the branch changes against the checkout's commit since the run's last push to it; one the checkout holds as that commit has it again is sent as the commit has it, and a file gone from both is sent as a deletion. A merge commit's tree starts from the base it merges, so it sends none of them. */
  readonly held?: readonly string[];
}

/** A push that landed: the branch's new head, and the paths the branch changes against the checkout's commit now, which the next push sends too. */
export interface Pushed {
  readonly head: string;
  readonly held: readonly string[];
}

/**
 * Lists the files to commit: the paths changed now, only those recorded before the checks ran, and the held paths the checkout holds as its commit has them again; none of them protected unless a person cleared it, all scanned for credentials first and read from the slot.
 * @param ports The ports.
 * @param slot The checkout.
 * @param guarded The project's protected globs, the protected paths a person cleared, and the paths the branch held.
 * @param signal Stops the reads and the scan.
 * @returns The files with the paths changed now, or the stop.
 */
async function filesOf(
  ports: CardPorts,
  slot: SlotFacts,
  guarded: {
    readonly globs: readonly string[];
    readonly cleared: readonly string[];
    readonly held: readonly string[];
  },
  signal: AbortSignal,
): Promise<
  Result<
    { readonly files: readonly CommitFile[]; readonly changed: readonly string[] },
    CallFailure
  >
> {
  const tree = await ports.tree(slot, signal);
  if (!tree.ok) return tree;
  const paths = recordedPaths({ root: slot.path, paths: tree.value.recorded }, tree.value.changed);
  if (!paths.ok)
    return err(stop(problem(errors, 'error_paths_unrecorded', { paths: paths.error.join(', ') })));
  const sent = [...paths.value, ...guarded.held.filter((path) => !paths.value.includes(path))];
  const touched = protectedPaths(slot.path, guarded.globs, sent).filter(
    (path) => !guarded.cleared.includes(path),
  );
  if (touched.length > 0)
    return err(stop(problem(errors, 'error_protected_path', { paths: touched.join(', ') })));
  const scanned = await ports.scan(slot, sent, signal);
  if (!scanned.ok) return err(stop(problem(errors, 'error_scan_refused', scanned.error)));
  const files: CommitFile[] = [];
  for (const path of sent) {
    const contents = await ports.read(slot, path);
    if (!contents.ok) return contents;
    files.push({ path, contents: contents.value });
  }
  return ok({ files, changed: paths.value });
}

/**
 * The commits a push sends: the change as one commit, or the commits the review rounds saved, each as git holds it, the last on top; a protected path any of them touches that no person cleared ends the run.
 * @param target The checkout, the project's protected globs and the paths a person cleared.
 * @param one The change as one commit.
 * @param history The saved commits, oldest first, none to send the change as one commit.
 * @returns The top commit with the commits under it, or the stop.
 */
function layered(
  target: Pick<PushTarget, 'slot' | 'project' | 'cleared'>,
  one: Pick<CommitRequest, 'message' | 'files'>,
  history: readonly Pick<CommitRequest, 'message' | 'files'>[],
): Result<Pick<CommitRequest, 'message' | 'files' | 'history'>, CallFailure> {
  const top = history.at(-1);
  if (top === undefined) return ok(one);
  const paths = history.flatMap((commit) => commit.files.map((file) => file.path));
  const touched = protectedPaths(target.slot.path, target.project.protected, paths).filter(
    (path) => !(target.cleared ?? []).includes(path),
  );
  if (touched.length > 0)
    return err(stop(problem(errors, 'error_protected_path', { paths: touched.join(', ') })));
  return ok({ ...top, history: history.slice(0, -1) });
}

/**
 * Commits the recorded paths on a branch with the checkout's commit, or the commit it is pushed onto, as the expected head, after the credential scan, signed off when the project's repository asks for it, with each path an earlier push changed that the checkout put back; the commits the review rounds saved go instead of one commit when given, in one move of the branch. An empty change, a protected path no person cleared, and a branch that moved, end the run.
 * @param ports The ports.
 * @param target Who asked, the project, the checkout and the branch.
 * @param message The commit message.
 * @param signal Stops the call.
 * @param history The commits the review rounds saved, oldest first; none sends the change as one commit.
 * @returns The new head with the paths the branch changes now, or the failure.
 */
export async function pushed(
  ports: CardPorts,
  target: PushTarget,
  message: string,
  signal: AbortSignal,
  history: readonly Pick<CommitRequest, 'message' | 'files'>[] = [],
): Promise<Result<Pushed, CallFailure>> {
  const team = teamOnly(target);
  if (!team.ok) return team;
  const forge = forgeOf(ports, target.project.mount);
  if (!forge.ok) return forge;
  const guarded = {
    globs: target.project.protected,
    cleared: target.cleared ?? [],
    held: target.merge === undefined ? (target.held ?? []) : [],
  };
  const listed = await filesOf(ports, target.slot, guarded, signal);
  if (!listed.ok) return listed;
  const { files, changed } = listed.value;
  if (changed.length === 0) return err(stop(problem(errors, 'error_change_empty')));
  const commits = layered(target, { message, files }, history);
  if (!commits.ok) return commits;
  const made = await forge.value.commit(
    {
      repository: target.project.repository,
      branch: target.branch,
      expectedHead: target.onto ?? target.slot.base,
      ...commits.value,
      signOff: target.project.signOff,
      ...(target.merge === undefined ? {} : { merge: target.merge }),
    },
    signal,
  );
  return made.ok ? ok({ head: made.value.sha, held: changed }) : made;
}

/**
 * Reads the paths the checkout changes against its commit, which a push whose answer was lost left the branch changing.
 * @param ports The ports.
 * @param slot The checkout.
 * @param signal Stops the read.
 * @returns The paths, or the failure.
 */
async function heldNow(
  ports: CardPorts,
  slot: SlotFacts,
  signal: AbortSignal,
): Promise<Result<readonly string[], CallFailure>> {
  const tree = await ports.tree(slot, signal);
  return tree.ok ? ok(tree.value.changed) : tree;
}

/**
 * Tells whether a push was refused because the change holds no file.
 * @param failure The refusal.
 * @returns True for an empty change.
 */
export function emptyChange(failure: CallFailure): boolean {
  return 'code' in failure && failure.code === 'error_change_empty';
}

/**
 * Looks up a push whose answer was lost: the branch moved off the checkout's commit, or the commit it is pushed onto, which only this run does, or it did not.
 * @param ports The ports.
 * @param target The project, the checkout and the branch.
 * @param signal Stops the read.
 * @returns The new head, absent, or the failure.
 */
export async function pushFound(
  ports: CardPorts,
  target: PushTarget,
  signal: AbortSignal,
): Promise<Result<{ readonly head: string } | 'absent', CallFailure>> {
  const forge = forgeOf(ports, target.project.mount);
  if (!forge.ok) return forge;
  const head = await forge.value.head(target.project.repository, target.branch, signal);
  if (!head.ok) return head;
  if (head.value === undefined || head.value === (target.onto ?? target.slot.base))
    return ok('absent');
  return ok({ head: head.value });
}

/**
 * Pushes the change on the run's branch with the base as the expected head, in one move of the branch: the commits the review rounds saved, the change and then each round's fixes, or, when none can be read, one commit under the implementer's commit message or else the pull request's title; only the protected paths the question before it showed a person go through; a branch that moved is a conflict that ends the run.
 * @param ports The ports.
 * @param state The branched state.
 * @param signal Stops the call.
 * @returns The state with the new head, or the failure.
 */
export async function committed(
  ports: CardPorts,
  state: z.infer<typeof Branched>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Committed>, CallFailure>> {
  const target = { ...state, cleared: touchedProtected(state) };
  const message = state.work.commitMessage ?? pullTitle(state.plan);
  const { saved } = state.slot;
  const history = saved === undefined ? ok([]) : await ports.history(state.slot, saved, signal);
  if (!history.ok) return history;
  const head = await pushed(ports, target, message, signal, history.value);
  return head.ok ? ok({ ...state, head: head.value.head, held: [...head.value.held] }) : head;
}

/**
 * Looks up a commit call whose answer was lost: the branch moved off the base, which only this run does, or it did not.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the read.
 * @returns The state with the head, absent, or the failure.
 */
export async function commitFound(
  ports: CardPorts,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Committed> | 'absent', CallFailure>> {
  const state = await carried(ports, context, context.step, Branched);
  if (!state.ok) return state;
  const head = await pushFound(ports, state.value, signal);
  if (!head.ok) return head;
  if (head.value === 'absent') return ok('absent');
  const held = await heldNow(ports, state.value.slot, signal);
  return held.ok ? ok({ ...state.value, head: head.value.head, held: [...held.value] }) : held;
}

/**
 * The CI progress of a pull request just opened or found, or of a new head, waiting from now.
 * @param ports The ports, for the time.
 * @param before The CI progress of the head before, whose reported checks the new head waits a while for; none for a pull request just opened.
 * @returns The progress.
 */
export function fresh(
  ports: Pick<CardPorts, 'now'>,
  before?: z.infer<typeof Drafted>['ci'],
): z.infer<typeof Drafted>['ci'] {
  const startedAt = ports.now().toISOString();
  return {
    startedAt,
    reruns: {},
    rerunning: [],
    base: null,
    baseRerun: false,
    ready: null,
    stopped: null,
    failing: null,
    expected: before === undefined ? [] : reportedOf(before),
    reported: [],
  };
}

/**
 * The check names a head reported when CI decided on it, or, for a state from before they were kept, those its ready decision read.
 * @param ci The head's CI progress.
 * @returns The names, once each, as many as the progress keeps.
 */
function reportedOf(ci: z.infer<typeof Drafted>['ci']): string[] {
  const read = (ci.ready?.checks ?? []).map((check) => check.name);
  return keptNames([...ci.reported, ...read]);
}

/** Why a catch-up whose merge leaves nothing of the change is not pushed. */
const alreadyMerged =
  'The default branch already holds the whole change, so the merge would leave this pull request empty.';

/** The message of a commit that fixes a real CI failure. */
const repairMessage = 'Fix the checks that failed in CI';

/**
 * The state after a CI fix was pushed: the new head and the paths the branch changes now, whose CI starts over from now and waits a while for the checks the head before reported.
 * @param ports The ports, for the time.
 * @param state The drafted state before the push.
 * @param push The new head and held paths.
 * @returns The state.
 */
function repushedTo(
  ports: Pick<CardPorts, 'now'>,
  state: z.infer<typeof Drafted>,
  push: Pushed,
): z.infer<typeof Drafted> {
  return { ...state, head: push.head, held: [...push.held], ci: fresh(ports, state.ci) };
}

/**
 * Says why a push was refused, in the problem's words when it has them.
 * @param failure The refusal.
 * @returns The reason.
 */
function refusalOf(failure: CallFailure): string {
  const said = 'message' in failure ? failure.message : undefined;
  return typeof said === 'string' ? said : `The forge refused the push (${failure.kind}).`;
}

/**
 * Pushes the CI fixer's change onto the pull request's head, after the credential scan; a fix the checks refused passes on, for the CI stage to send back to the fixer. Only the protected paths a person cleared go through, since the push commits the whole change again; the session guard keeps the fixer off them, and a further edit of a cleared path is not asked about again. During a catch-up the push is a merge commit whose second parent is the base it merged, and a refusal that will not pass is kept as the catch-up's failure, which a failed check or a conflict left behind skips.
 * @param ports The ports.
 * @param state The drafted state after the checks ran on the fix or the merge.
 * @param signal Stops the call.
 * @returns The state with the new head and fresh CI progress, the state with the catch-up's failure, or the failure.
 */
export async function repushed(
  ports: CardPorts,
  state: z.infer<typeof Drafted>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Drafted>, CallFailure>> {
  const { catchUp } = state;
  if (state.ci.failing !== null || catchUp.failure !== null) return ok(state);
  const cleared = touchedProtected(state);
  const merge = catchUp.merging === null ? {} : { merge: catchUp.merging };
  const message =
    catchUp.merging === null ? repairMessage : `Merge branch '${state.project.defaultBranch}'`;
  const target = { ...state, onto: state.head, cleared, ...merge };
  const head = await pushed(ports, target, message, signal);
  if (head.ok) return ok(repushedTo(ports, state, head.value));
  if (catchUp.merging === null || head.error.retry !== 'permanent') return head;
  const failure = emptyChange(head.error) ? alreadyMerged : refusalOf(head.error);
  return ok({ ...state, catchUp: { ...catchUp, failure } });
}

/**
 * Looks up a CI fix push whose answer was lost: the branch moved off the pull request's head, which only this run does, or it did not.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the read.
 * @returns The state with the new head, absent, or the failure.
 */
export async function repushFound(
  ports: CardPorts,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Drafted> | 'absent', CallFailure>> {
  const state = await carried(ports, context, context.step, Drafted);
  if (!state.ok) return state;
  const head = await pushFound(ports, { ...state.value, onto: state.value.head }, signal);
  if (!head.ok) return head;
  if (head.value === 'absent') return ok('absent');
  const held = await heldNow(ports, state.value.slot, signal);
  if (!held.ok) return held;
  return ok(repushedTo(ports, state.value, { head: head.value.head, held: held.value }));
}

/** How long a run over the pull request limit waits before it counts again. */
export const paceSeconds = 300;

/**
 * Counts the pull requests Edgar opened across the workspace in the last hour and day: under both `prs_per_hour` and `prs_per_day` goes on to the draft; over either waits and counts again, unless the wait would pass the run's deadline, which tells the card why and ends the run.
 * @param ports The ports.
 * @param context The step's context, whose transaction the count and the comment join.
 * @param state The committed state.
 * @returns A jump to the draft, the state the wait holds, or the jump that ends the run.
 */
export async function paced(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Committed>,
): Promise<
  Result<
    | z.infer<typeof Committed>
    | Jump<'draft' | 'ended', z.infer<typeof Committed> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const pace = await ports.pace(context);
  const { prsPerHour, prsPerDay } = ports.limits;
  if (pace.lastHour < prsPerHour && pace.lastDay < prsPerDay) return ok(new Jump('draft', state));
  if (ports.now().getTime() + paceSeconds * 1000 < pace.deadline.getTime()) return ok(state);
  const counts = { hour: pace.lastHour, day: pace.lastDay };
  const found = problem(errors, 'error_pulls_limited', counts);
  return ok(await halted(ports, context, state, pullsLimitedText(counts), found));
}

/**
 * After the wait, counts again.
 * @param ports The ports.
 * @param context The step's context.
 * @returns The jump back to the count with the state the wait held, or the failure.
 */
export async function repaced(
  ports: CardPorts,
  context: LocalContext,
): Promise<Result<Jump<'pace', z.infer<typeof Committed>>, CallFailure>> {
  const state = await carried(ports, context, 'pace-wait', Committed);
  return state.ok ? ok(new Jump('pace', state.value)) : state;
}

/**
 * Adds the labels the project's repository names to its pull request, when it names some and the forge can label; adding a label twice is harmless, so a retried step labels again.
 * @param forge The forge.
 * @param project The project.
 * @param pull The pull request's number.
 * @param signal Stops the call.
 * @returns Nothing, or the failure, which fails the step.
 */
async function labeled(
  forge: Forge,
  project: ProjectFacts,
  pull: number,
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  if (project.labels.length === 0 || forge.label === undefined) return ok(undefined);
  return forge.label(project.repository, pull, project.labels, signal);
}

/**
 * Opens the draft pull request, or takes the open one from the run's branch, so a crash never opens a second, then labels it.
 * @param ports The ports.
 * @param context The step's context, for the card filed for the run.
 * @param state The committed state.
 * @param signal Stops the calls.
 * @returns The state with the pull request, or the failure.
 */
export async function drafted(
  ports: CardPorts,
  context: StepContext,
  state: z.infer<typeof Committed>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Drafted>, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return forge;
  const { repository, defaultBranch } = state.project;
  const found = await forge.value.findPull(repository, state.branch, signal);
  if (!found.ok) return found;
  const naming = await ports.naming(context);
  if (!naming.ok) return naming;
  const shown = { ...state, ...(await firstShown(ports, state, signal)) };
  const opened =
    found.value === undefined
      ? await forge.value.openDraft(
          {
            repository,
            head: state.branch,
            base: defaultBranch,
            ...textOf(
              shown,
              ports,
              state.project.ci === 'none' ? { kind: 'none' } : { kind: 'running' },
              state.partOutcomes ?? [],
              naming.value,
            ),
          },
          signal,
        )
      : ok(found.value);
  if (!opened.ok) return opened;
  const pull = {
    number: opened.value.number,
    url: opened.value.url,
    private: opened.value.private === true,
  };
  const tagged = await labeled(forge.value, state.project, pull.number, signal);
  if (!tagged.ok) return tagged;
  return ok({ ...shown, pull, ci: fresh(ports), repairs: 0, catchUp: noCatchUp });
}

/**
 * Looks up a draft call whose answer was lost: an open pull request from the run's branch, labeled again since the lost answer may have come before its labels, or none.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the read.
 * @returns The state with the pull request, absent, or the failure.
 */
export async function draftFound(
  ports: CardPorts,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Drafted> | 'absent', CallFailure>> {
  const state = await carried(ports, context, context.step, Committed);
  if (!state.ok) return state;
  const forge = forgeOf(ports, state.value.project.mount);
  if (!forge.ok) return forge;
  const found = await forge.value.findPull(
    state.value.project.repository,
    state.value.branch,
    signal,
  );
  if (!found.ok) return found;
  if (found.value === undefined) return ok('absent');
  const tagged = await labeled(forge.value, state.value.project, found.value.number, signal);
  if (!tagged.ok) return tagged;
  return ok({
    ...state.value,
    ...(await firstShown(ports, state.value, signal)),
    pull: {
      number: found.value.number,
      url: found.value.url,
      private: found.value.private === true,
    },
    ci: fresh(ports),
    repairs: 0,
    catchUp: noCatchUp,
  });
}
