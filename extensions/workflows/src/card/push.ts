import {
  err,
  ok,
  operationId,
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
  clipUnits,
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
import { personReason } from './vetting';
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
  proofOnly,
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

/** What the body says when a person changed how the pull request stands after Edgar's last decision, which Edgar leaves as it is. */
const personSetText =
  'A person changed how this pull request stands after my last decision, so I left it as it is.';

/** A vetted state, with its pull request once one is open, and its head with the heads its pictures show once committed. */
type Texted = z.infer<typeof Vetted> & {
  readonly pull?: { readonly private: boolean };
  readonly head?: string;
  readonly shown?: string;
  readonly pictured?: string;
  readonly held?: readonly string[];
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
 * The title and body of the run's pull request; what changed is the verifier's account of the diff, or the plan's summary when it gave none; the body gives what a reviewer must check for a hold that asks only for proof, or what a person decides before merge for any other hold and each protected path the change touches, as `heldLine` says, the analyst's cause, or else triage's reason, the verifier's risk, the CI as it stands, what the verifier found untested, the checks only a person can run, the other pull requests closed or open that make the same change or change some of the same lines, and the card's link when the project says its repository is private and the forge agreed when the pull request opened, so the body opened with has no link and the update after CI adds it.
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
    left: left === undefined ? null : personSetText,
    ...(state.landed?.state === 'closed' ? { reopens: state.landed.url } : {}),
    ...(state.touched === undefined ? {} : { touched: state.touched.url }),
    ...(state.rebased === undefined ? {} : { rebased: state.rebased.url }),
    near: (state.waiting?.near ?? []).flatMap((change) =>
      change.url === undefined ? [] : [{ title: untrusted(change.title), url: change.url }],
    ),
    held: heldItems(state.vetting, touchedProtected(state)),
  });
}

/**
 * What a person settles before merge, one plain statement each: the protected paths the change touches, which the person who merges approves, since a protected path never blocks the push; then, for a change held for more than proof, why a person decides on it; a hold for proof only says why a reviewer checks it only when it lists no check a person must run, since those checks say it already.
 * @param vetting The verdict.
 * @param touched The protected paths the change touches.
 * @returns The statements, none when nothing is open.
 */
function heldItems(
  vetting: z.infer<typeof Vetted>['vetting'],
  touched: readonly string[],
): readonly string[] {
  const guarded =
    touched.length === 0
      ? []
      : [`This change edits paths the project marks protected: ${touched.join(', ')}.`];
  if (vetting.verdict !== 'hold') return guarded;
  const because = heldBecause(vetting.riskReason);
  const listed = (vetting.personChecks ?? []).length > 0;
  if (listed && vetting.riskReason === personReason) return guarded;
  if (!proofOnly(vetting)) return [...guarded, `A person decides on this change ${because}`];
  return listed ? guarded : [...guarded, `A reviewer checks this change ${because}`];
}

/**
 * What the review rounds of a run were, whether its project turns review off, and the real defects outside the change it carried across a plan sent back, as the body's review fold and the review comment both read them.
 * @param state Any state with the rounds and the project.
 * @returns The rounds, whether review is off and the carried defects.
 */
export function reviewOf(
  state: Pick<z.infer<typeof Vetted>, 'rounds' | 'project' | 'outsideDefects'>,
): {
  readonly rounds: z.infer<typeof Vetted>['rounds'];
  readonly reviewOff: boolean;
  readonly outsideDefects?: NonNullable<z.infer<typeof Vetted>['outsideDefects']>;
} {
  const reviewOff = state.project.stages.review?.enabled === false;
  const { rounds, outsideDefects } = state;
  return { rounds, reviewOff, ...(outsideDefects === undefined ? {} : { outsideDefects }) };
}

/** The open pull request a run takes over: its head branch, its number, its link and the head the branch is at. */
interface Takeover {
  readonly branch: string;
  readonly number: number;
  readonly url: string;
  readonly head: string;
}

/**
 * The pull request a run takes over: the newest one a run of its card opened in its project, a retry or an earlier run, whose runs all ended, that is still open in the project's repository from a branch there into its default branch, ready or a draft, since every pull request Edgar opens is ready, at the head Edgar last pushed to it, so a person's commits on it are never dropped; one the forge no longer finds is passed over. None when the forge cannot set a pull request's description, so the run opens its own as before.
 * @param ports The ports.
 * @param context The step's context.
 * @param forge The forge.
 * @param state The vetted state.
 * @param signal Stops the calls.
 * @returns The pull request, none, or the failure.
 */
async function takeable(
  ports: CardPorts,
  context: StepContext,
  forge: Forge,
  state: z.infer<typeof Vetted>,
  signal: AbortSignal,
): Promise<Result<Takeover | undefined, CallFailure>> {
  if (forge.editBody === undefined) return ok(undefined);
  const family = await ports.family(context);
  if (!family.ok) return family;
  const { repository, defaultBranch } = state.project;
  for (const earlier of family.value.filter((pull) => pull.ended)) {
    const read = await forge.pull(repository, earlier.number, signal);
    if (!read.ok && read.error.kind === 'not_found') continue;
    if (!read.ok) return read;
    const pull = read.value;
    const from = (pull.headRepository ?? repository).toLowerCase() === repository.toLowerCase();
    const into = (pull.base ?? defaultBranch) === defaultBranch;
    const ours = earlier.head !== undefined && pull.headSha === earlier.head;
    const open = pull.state === 'open';
    if (pull.url === earlier.url && open && from && into && ours)
      return ok({ branch: pull.head, number: pull.number, url: pull.url, head: pull.headSha });
  }
  return ok(undefined);
}

/**
 * Creates the run's branch at the base commit, after checking the author and the frozen inputs; a run that takes over an earlier run's open pull request, as `takeable` says, pushes to that pull request's branch instead and creates none.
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
  const taken = await takeable(ports, context, forge.value, state, signal);
  if (!taken.ok) return taken;
  if (taken.value !== undefined) {
    const { branch, ...takeover } = taken.value;
    return ok({ ...state, branch, takeover });
  }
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
 * Lists the protected paths the change touches, which the pull request names under Open before merge for the person who merges: those any review round changed, since each round's commit is pushed, and those the branch changes against its base once pushed, so a repair's path counts too.
 * @param state A reviewed state, with the paths the branch changes once it was pushed.
 * @returns The touched paths, relative to the checkout.
 */
function touchedProtected(
  state: Pick<z.infer<typeof Reviewed>, 'slot' | 'project' | 'rounds'> & {
    readonly held?: readonly string[];
  },
): readonly string[] {
  const changed = new Set([
    ...state.rounds.flatMap((round) => round.changedPaths),
    ...(state.held ?? []),
  ]);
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
  /** What a review's push must leave as the pull request's author wrote it: its protected and forge configuration globs, and the paths among them the push may send because their content is still the author's. A card's push or a revision's has none: a protected path never blocks it, and the pull request names it under Open before merge for the person who merges. */
  readonly kept?: { readonly globs: readonly string[]; readonly cleared: readonly string[] };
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
 * Refuses a push that sends a path the project marks never_edit, before anything is committed, with a hand-off that names each such path once and the change a person makes there by hand, by the first line of its commit message.
 * @param root The checkout's folder.
 * @param globs The project's never_edit globs.
 * @param paths The paths the push sends.
 * @param message The commit message of the change.
 * @returns Nothing, or the stop.
 */
function neverEdited(
  root: string,
  globs: readonly string[],
  paths: readonly string[],
  message: string,
): Result<void, CallFailure> {
  const touched = [...new Set(protectedPaths(root, globs, paths))];
  const change = clipUnits(message.split('\n')[0]?.trim() ?? '', 200);
  return touched.length === 0
    ? ok(undefined)
    : err(stop(problem(errors, 'error_never_edit_path', { paths: touched.join(', '), change })));
}

/**
 * Lists the files to commit: the paths changed now, only those recorded before the checks ran, and the held paths the checkout holds as its commit has them again; none of them never_edit, none protected unless a person cleared it, all scanned for credentials first and read from the slot.
 * @param ports The ports.
 * @param slot The checkout.
 * @param guarded The project's never_edit globs, its protected globs, the protected paths a person cleared, the paths the branch held, and the commit message a never_edit hand-off names the change by.
 * @param signal Stops the reads and the scan.
 * @returns The files with the paths changed now, or the stop.
 */
async function filesOf(
  ports: CardPorts,
  slot: SlotFacts,
  guarded: {
    readonly neverEdit: readonly string[];
    readonly globs: readonly string[];
    readonly cleared: readonly string[];
    readonly held: readonly string[];
    readonly message: string;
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
  const barred = neverEdited(slot.path, guarded.neverEdit, sent, guarded.message);
  if (!barred.ok) return barred;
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
 * The commits a push sends: the change as one commit, or the commits the review rounds saved, each as git holds it, the last on top; a never_edit path any of them touches, or a protected path no person cleared, ends the run.
 * @param target The checkout, the project's never_edit globs, its protected globs and the paths a person cleared.
 * @param one The change as one commit.
 * @param history The saved commits, oldest first, none to send the change as one commit.
 * @returns The top commit with the commits under it, or the stop.
 */
function layered(
  target: Pick<PushTarget, 'slot' | 'kept' | 'project'>,
  one: Pick<CommitRequest, 'message' | 'files'>,
  history: readonly Pick<CommitRequest, 'message' | 'files'>[],
): Result<Pick<CommitRequest, 'message' | 'files' | 'history'>, CallFailure> {
  const top = history.at(-1);
  if (top === undefined) return ok(one);
  const paths = history.flatMap((commit) => commit.files.map((file) => file.path));
  const barred = neverEdited(target.slot.path, target.project.neverEdit, paths, one.message);
  if (!barred.ok) return barred;
  const touched = protectedPaths(target.slot.path, target.kept?.globs ?? [], paths).filter(
    (path) => !(target.kept?.cleared ?? []).includes(path),
  );
  if (touched.length > 0)
    return err(stop(problem(errors, 'error_protected_path', { paths: touched.join(', ') })));
  return ok({ ...top, history: history.slice(0, -1) });
}

/**
 * Commits the recorded paths on a branch with the checkout's commit, or the commit it is pushed onto, as the expected head, after the credential scan, signed off when the project's repository asks for it, with each path an earlier push changed that the checkout put back; the commits the review rounds saved go instead of one commit when given, in one move of the branch. An empty change, a never_edit path, a protected path no person cleared, and a branch that moved, end the run.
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
    neverEdit: target.project.neverEdit,
    globs: target.kept?.globs ?? [],
    cleared: target.kept?.cleared ?? [],
    held: target.merge === undefined ? (target.held ?? []) : [],
    message,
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
 * Where a run's first push starts: on the head of the pull request it took over, as a merge commit whose second parent is the checkout's commit and whose tree is the change on that commit, so the branch only moves forward and the earlier run's commits no longer count; from the checkout's commit otherwise.
 * @param state The branched state.
 * @returns The commit the push expects the branch at and the commit it merges, or none.
 */
function startOf(state: z.infer<typeof Branched>): Pick<PushTarget, 'onto' | 'merge'> {
  return state.takeover === undefined ? {} : { onto: state.takeover.head, merge: state.slot.base };
}

/**
 * Pushes the change on the run's branch with the base as the expected head, in one move of the branch: the commits the review rounds saved, the change and then each round's fixes, or, when none can be read, one commit under the implementer's commit message or else the pull request's title; only the protected paths the question before it showed a person go through; a branch that moved is a conflict that ends the run. A run that took over a pull request pushes the change as one merge commit onto its head, as `startOf` says, since a merge commit carries no commits under it.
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
  const target = { ...state, ...startOf(state) };
  const message = state.work.commitMessage ?? pullTitle(state.plan);
  const { saved } = state.slot;
  const one = saved === undefined || state.takeover !== undefined;
  const history = one ? ok([]) : await ports.history(state.slot, saved, signal);
  if (!history.ok) return history;
  const head = await pushed(ports, target, message, signal, history.value);
  return head.ok ? ok({ ...state, head: head.value.head, held: [...head.value.held] }) : head;
}

/**
 * Looks up a commit call whose answer was lost: the branch moved off the base, or off the head of the pull request the run took over, which only this run does, or it did not.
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
  const head = await pushFound(ports, { ...state.value, ...startOf(state.value) }, signal);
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
  const merge = catchUp.merging === null ? {} : { merge: catchUp.merging };
  const message =
    catchUp.merging === null ? repairMessage : `Merge branch '${state.project.defaultBranch}'`;
  const target = { ...state, onto: state.head, ...merge };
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
 * The title and description a run's pull request opens with, CI not yet done.
 * @param state The committed state, with the pictures it shows.
 * @param ports The ports.
 * @param naming How the run names its cards.
 * @returns The title and the description.
 */
function openingText(
  state: Texted & Pick<z.infer<typeof Committed>, 'partOutcomes'>,
  ports: CardPorts,
  naming: CardNaming,
): ReturnType<typeof textOf> {
  const ci: CiState = state.project.ci === 'none' ? { kind: 'none' } : { kind: 'running' };
  return textOf(state, ports, ci, state.partOutcomes ?? [], naming);
}

/**
 * Makes the pull request a run took over its own: its description set to the run's, once per run, so a retried step sets it again with no second write. A pull request the run did not take over is left as it is.
 * @param forge The forge.
 * @param context The step's context, for the run id.
 * @param state The committed state.
 * @param pull The pull request's number.
 * @param body The run's description.
 * @param signal Stops the calls.
 * @returns Nothing, or the failure, which fails the step.
 */
async function retaken(
  forge: Forge,
  context: StepContext,
  state: z.infer<typeof Committed>,
  pull: number,
  body: string,
  signal: AbortSignal,
): Promise<Result<void, CallFailure>> {
  if (state.takeover === undefined || forge.editBody === undefined) return ok(undefined);
  const { repository } = state.project;
  const operation = operationId(`${context.runId}:takeover`, 0);
  return forge.editBody({ repository, pull, body, operationId: operation }, signal);
}

/**
 * Opens the draft pull request, or takes the open one from the run's branch, so a crash never opens a second, then labels it; one the run took over gets the run's description, as `retaken` says.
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
  const text = openingText(shown, ports, naming.value);
  const opened =
    found.value === undefined
      ? await forge.value.open(
          { repository, head: state.branch, base: defaultBranch, ...text },
          signal,
        )
      : ok(found.value);
  if (!opened.ok) return opened;
  if (found.value !== undefined) {
    const taken = await retaken(forge.value, context, state, found.value.number, text.body, signal);
    if (!taken.ok) return taken;
  }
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
 * Looks up a draft call whose answer was lost: an open pull request from the run's branch, labeled again since the lost answer may have come before its labels, and given the run's description when the run took it over, or none.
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
  const naming = await ports.naming(context);
  if (!naming.ok) return naming;
  const shown = { ...state.value, ...(await firstShown(ports, state.value, signal)) };
  const { body } = openingText(shown, ports, naming.value);
  const taken = await retaken(forge.value, context, state.value, found.value.number, body, signal);
  if (!taken.ok) return taken;
  const tagged = await labeled(forge.value, state.value.project, found.value.number, signal);
  if (!tagged.ok) return tagged;
  return ok({
    ...shown,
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
