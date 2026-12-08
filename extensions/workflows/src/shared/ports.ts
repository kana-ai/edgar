import type {
  CallFailure,
  CommitRequest,
  EvidenceProvider,
  Fetcher,
  Forge,
  LogSource,
  OwedWrite,
  Problem,
  ProviderError,
  RepositoryName,
  Result,
  ReviewLevel,
  RunEvidence,
  Sandbox,
  SilenceReason,
  UpstreamId,
} from '@edgar/core';
import type { CardNaming, LocalContext, QueuedNotice, StepContext } from '@edgar/engine';
import type { Announcement } from '../card/announce';
import type { OpenIncident, WindowFinding, WindowInput } from '../investigate/evidence';
import type { Fingerprint } from '../verdicts/review';
import type { z } from 'zod';
import type {
  ChangedLines,
  OtherCard,
  PartOutcome,
  ProjectFacts,
  PullPushed,
  RunInput,
} from './state';
import type { CheckExit, ProjectCheck, RunCheck } from '../verdicts/verify';

/** A run's checkout: its folder and the base commit it was made at. */
export interface SlotFacts {
  readonly path: string;
  readonly base: string;
}

/** What the slot's tree holds against the base: the paths recorded before the checks, the paths changed now, the diff size, the tree's fingerprint, the diff as git printed it, and the base lines each changed file's change replaces. */
export interface TreeFacts {
  readonly recorded: readonly string[];
  readonly changed: readonly string[];
  readonly diffLines: number;
  readonly fingerprint: Fingerprint;
  readonly text: string;
  readonly hunks: readonly ChangedLines[];
}

/** A pull request a run of the card opened: its number, its link, whether every run of the card that holds it has ended, and the head Edgar last pushed to it, absent when no run stored one. */
interface FamilyPull {
  readonly number: number;
  readonly url: string;
  readonly ended: boolean;
  readonly head?: string | undefined;
}

/** The change of another open run of the project that claimed its branch, or pushed one: its card's title, its card's key and link as the engine's `namedCard` names it, each when it may be shown, its pull request's address once it has one, and the lines its latest round changes. */
export interface ClaimedChange {
  readonly title: string;
  readonly key?: string;
  readonly url?: string;
  readonly pull?: string;
  readonly hunks: readonly ChangedLines[];
}

/** What merging the base into a checkout of the pull request's head left: the checkout's folder, and the paths git could not merge, none when it merged cleanly. */
export interface MergeFacts {
  readonly path: string;
  readonly conflicts: readonly string[];
}

/** One answer a person wait accepts: the value the wait parses, and how it reads. */
export interface QuestionOption {
  readonly optionId: string;
  readonly label: string;
}

/** A question a run asks a person before it waits: the wait it is for, its text, with Edgar's recommended answer where it has one (never ship, D67), and the answers that wait accepts. */
export interface AskedQuestion {
  readonly waitStep: string;
  readonly prompt: string;
  readonly options: readonly QuestionOption[];
  /** The id of the option Edgar recommends, which the question also says; none for a question that has none. */
  readonly recommendation?: string;
}

/** Edgar's own answer at a person wait: the wait, the option it takes, and how many questions that wait had with this one, so a replayed step decides once. */
export interface DecidedAnswer {
  readonly waitStep: string;
  readonly optionId: string;
  readonly count: number;
}

/** A decision to close a finding in its scanner, by a person or by Edgar on a proof that held: the note it keeps, why, and, for a batch Edgar closes only in part, the items it covers; without them it covers every item the run carries. */
export interface CloseDecision {
  readonly note: string;
  readonly reason: SilenceReason;
  readonly only?: readonly UpstreamId[];
}

/** The limits card.to-pr keeps, as the workspace's `[limits]` sets them: implement attempts after a refused verify, CI reruns of one failing check, minutes the CI stage waits on the forge, pull requests opened across the workspace in an hour and in a day, review rounds before the plan goes back to the planner, and the diff lines past which the pull request body calls the change large, off at 0. */
export interface RunLimits {
  readonly maxAttempts: number;
  readonly maxRepairs: number;
  readonly ciWaitMinutes: number;
  readonly prsPerHour: number;
  readonly prsPerDay: number;
  readonly reviewPasses: number;
  readonly largeDiffLines: number;
}

/** How many pull requests Edgar opened across the workspace in the last hour and the last day, and when this run's deadline passes. */
export interface PullPace {
  readonly lastHour: number;
  readonly lastDay: number;
  readonly deadline: Date;
}

/** Another run of the same change: its repository, the pull request it opened, if any, and how it ended without one, if it did. */
export type PartPull = z.infer<typeof PartOutcome>;

/** What one member of a change across repositories tells the others: it ended declined, covered by another change, failed, with what a person can do, its pull request closed without a merge or merged, or its pull request is ready, with why. */
export interface PartEnded {
  readonly ending: 'declined' | 'covered' | 'failed' | 'closed' | 'merged' | 'ready';
  readonly reason: string;
  /** What a person can do about a failure, as the failure says it. */
  readonly fix?: string;
  /** Set when the run declined only because it heard another member's decline, which the others then never judge again as a premise of its own. */
  readonly followed?: true;
  /** The head a ready pull request is ready on, so a part tells ready again after a new commit. */
  readonly head?: string;
}

/** Another member's ending as a member of a change across repositories hears it: the run that ended, by which each ending is told once, and its project. */
export interface HeardPart extends PartEnded {
  readonly run: string;
  readonly project: string;
}

/** What a claim of a pull request's branch found: free, claimed, or what keeps the push off. */
export type WriterClaim = 'free' | 'claimed' | 'opener' | 'revision' | 'review';

/** Every outside effect of card.to-pr; edgard provides them, tests fake them. Push credentials stay behind `forges`, which only remote steps on the host call. */
export interface CardPorts {
  /** Reads the input an earlier step of this run was stored with, which is how state crosses agent and wait steps; a step never stored reads as `error_step_input_missing`. */
  readonly stored: (context: StepContext, step: string) => Promise<Result<unknown, CallFailure>>;
  /** The run's project as the workspace configures it now. */
  readonly project: (context: StepContext) => Promise<Result<ProjectFacts, CallFailure>>;
  /** Owes a tracker write in the step's own transaction: to the tracker the run's feed names, or with `source`, as a comment on the item the run came from, on its feed's own mount, where a person's reply reaches the run whatever the tracker. */
  readonly owe: (context: LocalContext, write: OwedWrite, to?: 'source') => Promise<void>;
  /** Records the question the run's next person wait shows, in the step's own transaction. */
  readonly ask: (context: LocalContext, question: AskedQuestion) => Promise<void>;
  /** Answers the run's next person wait with Edgar's own decision, in the step's own transaction, so the wait takes it the moment it starts and nobody is asked. */
  readonly decide: (context: LocalContext, decided: DecidedAnswer) => Promise<void>;
  /** Owes a push Edgar made to a pull request from another run, a revision or a review, to the newest unfinished run of the project that opened that pull request, found by its link, in the step's own transaction, so that run decides afresh on the pushed head; a push already handed over is kept once, and a pull request no unfinished run opened, such as a person's, hears nothing. */
  readonly handOver: (context: LocalContext, pushed: PullPushed) => Promise<void>;
  /** Claims a pull request's branch for this run's push, in the step's own transaction, by the lock and rest test a revision starts under: free when no unfinished run of the project opened it, such as a person's; claimed while that run rests with no other writer, until the push is handed over; otherwise what keeps the push off, so it waits: the run that opened the pull request, working, a revision of it, or another review. */
  readonly claimWriter: (context: LocalContext, url: string) => Promise<WriterClaim>;
  /** Tells whether an unfinished run of a card holds a pull request, which shows the pictures of its own pushes; a review of it takes none. */
  readonly pullHeld: (context: StepContext, url: string) => Promise<Result<boolean, CallFailure>>;
  /** Releases the claims this run holds on a pull request's branch, in the step's own transaction, once its push was handed over or came to nothing. */
  readonly releaseWriter: (context: LocalContext) => Promise<void>;
  /** Tells whether the run is a replay, in a local step's own transaction: a replay ends before the branch with its change and findings kept, asks the forge for nothing that writes, and writes nothing outward. */
  readonly replay: (context: StepContext) => Promise<Result<boolean, CallFailure>>;
  /** Tells whether the item the run came from is from a mount whose scanner takes a close Edgar decides itself, on proof, for a reason: only a reason its feeder lists. */
  readonly closable: (context: LocalContext, reason: SilenceReason) => Promise<boolean>;
  /** Owes closing in its scanner the item the run came from and each other finding its batch carries, with the decision, in the step's own transaction and once per run and item, each as it was when the run started, so a scanner leaves open what it found since, which nobody judged; only the items the decision names when it names some; false when its mount cannot close findings, so nothing was owed. A close Edgar decides is checked with `closable` first. */
  readonly close: (context: LocalContext, decision: CloseDecision) => Promise<boolean>;
  /** Queues a notice for people, such as a Slack post, in the step's own transaction; a repeat of the same key in the run is kept once. A ready notice comes only inside an announcement, whose first words carry it, so nothing else can queue one. */
  readonly notify: (
    context: LocalContext,
    notice: Exclude<QueuedNotice, { readonly kind: 'pulls_ready' }> | Announcement,
    key: string,
  ) => Promise<void>;
  /** Tells whether a ready notice of the run's pull request was queued, in the step's own transaction. */
  readonly toldReady: (context: LocalContext) => Promise<boolean>;
  /** Tells the person who asked for the run, in the step's own transaction, that it stopped before its work was done and why, in place of the plain ending; a run nobody asked for tells nobody. */
  readonly unfinished: (context: LocalContext, reason: string) => Promise<void>;
  /** The forges by mount id. */
  readonly forges: ReadonlyMap<string, Forge>;
  /** The run limits. */
  readonly limits: RunLimits;
  /** Lists the project's other open cards Edgar has runs for, newest first, at most 50, in the step's own transaction. */
  readonly others: (context: LocalContext) => Promise<readonly OtherCard[]>;
  /** Takes the project's branch claim lock until the step's transaction ends, then lists the changes of the project's other open runs that claimed their branch or pushed one, whatever their start, never a replay's. */
  readonly claims: (context: LocalContext) => Promise<readonly ClaimedChange[]>;
  /** Lists the pull requests the runs of this run's card opened in its project, its retries and earlier runs included, newest first, so a change its own runs closed is never read as someone else's and a retry can take over one whose runs all ended. */
  readonly family: (context: StepContext) => Promise<Result<readonly FamilyPull[], CallFailure>>;
  /** Hears why another change could not be compared with the run's, such as a forge that could not be read or lines that could not be, so the run went on without counting it; it never stops the run. */
  readonly unchecked: (context: StepContext, failure: Pick<Problem, 'code' | 'message'>) => void;
  /** Hears that a run or pull request this run waited on stopped holding it, so the run went on; it never stops the run. */
  readonly unheld: (context: StepContext, failure: Pick<Problem, 'code' | 'message'>) => void;
  /** Hears that the end a wait kept could not be read, so the wait the run goes back to gets the other end, or its own length; it never stops the run. */
  readonly unkept: (context: StepContext, failure: Pick<Problem, 'code' | 'message'>) => void;
  /** Hears a registry answer that said nothing of a package's releases, such as a CDN's refusal or a body that does not read, so the dependency check left the package unjudged; it never stops the run. */
  readonly unjudged: (context: StepContext, failure: ProviderError) => void;
  /** Hears why a note on the run's pull request that decides nothing, such as the comment that says what the review did, could not be posted; it never stops the run. */
  readonly unposted: (context: StepContext, failure: Pick<Problem, 'code' | 'message'>) => void;
  /** Starts the run of one part of a change across repositories, on the same card in another project of the workspace, in the step's own transaction; a repeat for the same part finds the run the first made. */
  readonly startPart: (
    context: LocalContext,
    part: { readonly project: string; readonly input: RunInput },
  ) => Promise<Result<undefined, CallFailure>>;
  /** Lists the other projects the run's finding can be moved to, in the step's own transaction: those whose team feed reads the same mount into the same workflow and tracker, and that never ran it; none for a card a person wrote, and none once the finding has been in as many other projects as moves allow. */
  readonly movable: (context: LocalContext) => Promise<readonly string[]>;
  /** Starts the run of the same finding in one of those projects, in the step's own transaction, which its replies, closes and later versions then follow; false when it can no longer go there. */
  readonly move: (
    context: LocalContext,
    move: { readonly project: string; readonly input: RunInput },
  ) => Promise<Result<boolean, CallFailure>>;
  /** Reads how the run names its cards: the card filed on the tracker for its item, such as a scanner finding, which its pull request names in place of the item, none before it is filed and for a run of a person's card, and whether a machine wrote its items, whose own links are never shown. */
  readonly naming: (context: StepContext) => Promise<Result<CardNaming, CallFailure>>;
  /** Lists the other runs of this run's change, for a change across repositories: the pull request each opened so far, and how each that ended without one ended. */
  readonly parts: (context: StepContext) => Promise<Result<readonly PartPull[], CallFailure>>;
  /** Lists the other runs of this run's change as `parts` does, in the step's own transaction. */
  readonly partsNow: (context: LocalContext) => Promise<readonly PartPull[]>;
  /** Tells the other members of this run's change across repositories how this run stands, as a signal kept once on each, in the step's own transaction: a decline or a cover goes to every member, and anything else a part tells only the run that planned the change, which tells every part; a run in no change tells nobody. */
  readonly endPart: (context: LocalContext, ended: PartEnded) => Promise<void>;
  /** Takes the endings the other members of this run's change told it, or told an earlier attempt it retries, and it has not heard yet, oldest first, in the step's own transaction, so each is heard once. */
  readonly hearParts: (context: LocalContext) => Promise<readonly HeardPart[]>;
  /** Counts the pull requests opened lately, in the step's own transaction. */
  readonly pace: (context: LocalContext) => Promise<PullPace>;
  /** Makes the run's checkout at a full commit id and readies it, which the signal stops; idempotent per run. A checkout that already holds work at another commit is never handed back there: it is refused with `error_slot_not_at_base`. */
  readonly slot: (
    context: StepContext,
    repository: RepositoryName,
    base: string,
    signal: AbortSignal,
  ) => Promise<Result<string, CallFailure>>;
  /** Puts the run's checkout exactly at a full commit id over anything it held, as a step that judges a pull request's head needs: its mirror fetched, HEAD and every tracked file reset there, untracked files removed, its saved ref moved there, and readied; refused with `error_checkout_not_at_head` when HEAD is then any other commit, so no agent judges another tree. */
  readonly place: (
    context: StepContext,
    repository: RepositoryName,
    head: string,
    signal: AbortSignal,
  ) => Promise<Result<string, CallFailure>>;
  /** Puts the run's checkout at the pull request's head and merges the base commit into it with git, never a rebase, leaving the merge uncommitted, with any conflict markers in its files, and the change recorded against the base commit; each call starts again from the head. */
  readonly merge: (
    context: StepContext,
    repository: RepositoryName,
    commits: { readonly head: string; readonly base: string },
    signal: AbortSignal,
  ) => Promise<Result<MergeFacts, CallFailure>>;
  /** Whether the sandbox sessions and checks run in keeps them from writing a checkout's git metadata or running git that changes it; only then does a review round save its own commit in the checkout and a retry go on in the checkout of the run it retried, and otherwise the push sends one scanned commit and a retry gets a fresh checkout. */
  readonly protectsCheckoutHistory: boolean;
  /** Takes over the checkout a retry goes on in before the retry's first step reads it, once per retry: back at the commit its stage saved last, untracked files removed, or as it is when the stage saved none; nothing for a run in its own checkout. */
  readonly borrow: (context: StepContext, slot: SlotFacts) => Promise<Result<void, CallFailure>>;
  /** Runs project checks in session units on the slot. */
  readonly checks: (slot: SlotFacts) => RunCheck;
  /** Runs project checks in session units on a copy of the base commit as it is, to tell a failure the change made from one already there. */
  readonly baseline: (slot: SlotFacts) => RunCheck;
  /** Runs one test against the base commit's code with the new test files kept, in a session unit. */
  readonly onBase: (
    slot: SlotFacts,
    test: ProjectCheck,
    signal: AbortSignal,
  ) => Promise<Result<CheckExit, Problem>>;
  /** Reads the slot's tree against its base; refused for good with `error_checkout_off_base` when the checkout does not hold its base commit. */
  readonly tree: (slot: SlotFacts, signal: AbortSignal) => Promise<Result<TreeFacts, CallFailure>>;
  /** Fetches from the package registries the dependency check asks, and from no other host. */
  readonly registry: Fetcher;
  /** Reads one file of the slot, or null when the change deletes it. */
  readonly read: (slot: SlotFacts, path: string) => Promise<Result<Uint8Array | null, CallFailure>>;
  /** Saves the given paths of the slot's tree as one local commit on its HEAD, which nothing pushes until the branch step, and keeps it on the slot's kept ref so a later attempt finds it; HEAD itself when nothing changed since. HEAD must be `after`, the commit the last round saved, or a commit on it the kept ref names, which a save that stopped before its round was stored left and this save then replaces; any other HEAD is `error_history_rewritten`, since something else committed or rewrote the history. The kept ref is trusted because the workflow saves only when `protectsCheckoutHistory` holds, so only Edgar writes it. */
  readonly save: (
    slot: SlotFacts,
    commit: { readonly message: string; readonly after: string; readonly paths: readonly string[] },
    signal: AbortSignal,
  ) => Promise<Result<string, CallFailure>>;
  /** Reads the local commits from the slot's base to `head`, oldest first, each with its message and the files it changed as it holds them, a deleted one as null; none when the slot moved past `head`, its tree holds changes beyond it, or a file cannot be sent exactly as git holds it, so the push sends the change as one commit. */
  readonly history: (
    slot: SlotFacts,
    head: string,
    signal: AbortSignal,
  ) => Promise<Result<readonly Pick<CommitRequest, 'message' | 'files'>[], CallFailure>>;
  /** Scans the diff of the given paths for credentials; any finding or a scan that could not finish refuses. */
  readonly scan: (
    slot: SlotFacts,
    paths: readonly string[],
    signal: AbortSignal,
  ) => Promise<Result<undefined, { readonly reason: string }>>;
  /** The mounted evidence providers by mount id, asked once the checks passed and before the pull request opens. */
  readonly evidence: ReadonlyMap<string, EvidenceProvider>;
  /** Opens a sandbox on a slot's base and change for one provider's programs, until the signal fires; disposing it stops taking programs and removes its copies. */
  readonly sandbox: (
    slot: SlotFacts,
    changedPaths: readonly string[],
    signal: AbortSignal,
  ) => Sandbox & AsyncDisposable;
  /** Writes one provider's files to the run's folder, in a folder of that mount's own, or of the head they were taken again at in it, replacing what an earlier try wrote there, and gives each image among them a public name, returned by file name. */
  readonly keep: (
    context: StepContext,
    mount: string,
    files: RunEvidence['files'],
    take?: string,
  ) => Promise<Result<Readonly<Record<string, string>>, Problem>>;
  /** Hears why a provider's evidence is missing, since the pull request shows only the code. */
  readonly missed: (
    context: StepContext,
    mount: string,
    failure: Pick<Problem, 'code' | 'message'>,
  ) => void;
  /** The address the server's public image route is reached at, with no trailing slash, or null when it is not set, so the body links no image. */
  readonly publicAddress: string | null;
  readonly now: () => Date;
  /** Tells whether a forge account belongs to a workspace Admin, whose answer approves changes on a pull request anyone wrote; an account no member links is no Admin's. */
  readonly admin: (context: StepContext, account: string) => Promise<Result<boolean, CallFailure>>;
  /** Reads the review level of the member whose grant links a forge account; an account no member links, or a member who picked none, is at the default level. */
  readonly reviewLevel: (
    context: StepContext,
    account: string,
  ) => Promise<Result<ReviewLevel, CallFailure>>;
}

/** Every outside effect of window.investigate and window.file; edgard provides them, tests fake them. The investigator only reads: the logs are read here on the host, and filing is queued in a step's own transaction. */
export interface WindowPorts {
  /** Reads the input an earlier step of this run was stored with. */
  readonly stored: CardPorts['stored'];
  /** The mounted log sources by mount id. */
  readonly logs: ReadonlyMap<string, LogSource>;
  /** The incidents still open on a tracker, by fingerprint. */
  readonly incidents: (
    context: StepContext,
    tracker: string,
    signal: AbortSignal,
  ) => Promise<Result<readonly OpenIncident[], CallFailure>>;
  /** Counts the new cards the runs of a window's source filed on its tracker on the window's day, the day's collector left out, which is what a daily cap spends. */
  readonly filedToday: (
    context: StepContext,
    input: WindowInput,
    signal: AbortSignal,
  ) => Promise<Result<number, CallFailure>>;
  /** Queues one finding for a tracker in the step's own transaction: a new card for a new finding, a note on its incident's card for one seen again; a tracker that cannot take it says why. */
  readonly file: (
    context: LocalContext,
    tracker: string,
    finding: WindowFinding,
  ) => Promise<Result<undefined, CallFailure>>;
}
