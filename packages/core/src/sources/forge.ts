import type { ProviderError } from '../errors/provider';
import type { Secret } from '../extension/secret';
import type { Result } from '../result/value';
import type { FeedComment } from './feeder';

/** A repository on a forge, as "owner/name". */
export type RepositoryName = `${string}/${string}`;

/** One file of a commit: its path inside the repository and its new bytes, or null to delete it, and whether it is executable. */
export interface CommitFile {
  readonly path: string;
  readonly contents: Uint8Array | null;
  /** True for a file git marks executable; a forge that cannot say keeps a plain file. */
  readonly executable?: boolean;
}

/** A commit Edgar asks the forge to make on a branch, refused when the branch moved since `expectedHead`; with `signOff`, the forge ends each message with a Signed-off-by trailer of the account it commits as; with `merge`, it is a merge commit whose parents are `expectedHead` and `merge`, and whose files are the change against `merge`; with `history`, never with `merge`, those commits are laid on `expectedHead` first, oldest first, each on the one before, this one goes on top, and the branch moves once, to this one. */
export interface CommitRequest {
  readonly repository: RepositoryName;
  readonly branch: string;
  readonly expectedHead: string;
  readonly message: string;
  readonly files: readonly CommitFile[];
  readonly signOff?: boolean;
  readonly merge?: string;
  readonly history?: readonly Pick<CommitRequest, 'message' | 'files'>[];
}

/** A pull request as the forge reports it; `headRepository` is the "owner/name" of the repository its head branch is in, `author` the stable id of the account that opened it and `base` the branch it goes into, each absent when the forge does not say; `mergeCommit` is the commit a merge put on the base branch, set only once the forge says it was merged; `mergeable` is whether it merges into its base, unknown while the forge works it out, and absent from a forge that does not say; `private` is whether the repository it goes into is private, absent from a forge that does not say. */
export interface PullRequest {
  readonly number: number;
  readonly url: string;
  readonly head: string;
  readonly headSha: string;
  readonly headRepository?: string;
  readonly author?: string;
  readonly base?: string;
  readonly draft: boolean;
  readonly state: 'open' | 'closed' | 'merged';
  readonly mergeCommit?: string;
  readonly mergeable?: 'mergeable' | 'conflicting' | 'unknown';
  readonly private?: boolean;
}

/** A pull request that left the open state: merged, or closed without merging; `closedBy` names the account that merged or closed it, `closedBySelf` says the forge's own account closed it, and `mergeCommit` the commit a merge put on the base branch, each absent when the forge does not say; `paths` are the files it changes, as many as the forge lists. */
export interface ClosedPull {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly state: 'merged' | 'closed';
  readonly closedAt: Date;
  readonly closedBy?: string;
  readonly closedBySelf?: boolean;
  readonly mergeCommit?: string;
  readonly paths: readonly string[];
}

/** A pull request still open: its number, link and title, the branch it comes from and the commit at its head, the branch it goes into, whether its head branch is in another repository, such as a fork, when it was last updated, the start of its description, as many characters as the forge sends, the files it changes, as many as the forge lists, and whether it changes more files than that; the title, the description and the paths are the forge's, untrusted. */
export interface OpenPull {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly head: string;
  readonly headSha: string;
  readonly base: string;
  readonly fork: boolean;
  readonly updatedAt: Date;
  readonly body: string;
  readonly paths: readonly string[];
  readonly filesCut: boolean;
}

/** A repository's open pull requests, whether that is all of them, false when the forge stopped at its page limit, and whether the repository is private, on the forge's own word. */
export interface OpenPulls {
  readonly pulls: readonly OpenPull[];
  readonly complete: boolean;
  readonly private: boolean;
}

/** What a list of closed pull requests asks for: the repository, the branch they went into, the earliest close kept, whether a list the forge kept from a moment ago may answer, false when the reader must see every close up to now, and the most pages the forge reads. */
export interface ClosedPullsRequest {
  readonly repository: RepositoryName;
  readonly base: string;
  readonly since: Date;
  readonly fresh: boolean;
  readonly pages: number;
}

/** One file a pull request changes: its path and its hunks in unified diff form against the pull request's base, absent when the forge sends none, such as for a binary or very large file. */
export interface FilePatch {
  readonly path: string;
  readonly patch?: string;
}

/** What Edgar asks the forge to open: a pull request ready for review, never a draft, from a branch Edgar pushed, into the base branch. */
export interface OpenRequest {
  readonly repository: RepositoryName;
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
}

/** A pull request body Edgar sets once per operation: the forge ends it with the operation's marker, and a body that already carries the marker is left as it is. */
export interface BodyEdit {
  readonly repository: RepositoryName;
  readonly pull: number;
  readonly body: string;
  readonly operationId: string;
}

/** One note of a review, on a line range of the pull request's new side. */
export interface ReviewNote {
  /** The file's path inside the repository. */
  readonly path: string;
  /** The first line of the range, 1-based, on the pull request's new side. */
  readonly start: number;
  /** The last line of the range, 1-based, never before `start`. */
  readonly end: number;
  /** What the note says. */
  readonly body: string;
  /** The exact text that replaces the range, offered as a one-click change, with no fence; empty deletes the lines. */
  readonly suggestion?: string;
}

/** A review Edgar posts once per operation on a pull request; it comments or asks for changes, and never approves. */
export interface ReviewRequest {
  /** The repository the pull request goes into. */
  readonly repository: RepositoryName;
  /** The pull request's number. */
  readonly pull: number;
  /** The commit the notes' lines belong to. */
  readonly commit: string;
  /** Whether the review only comments or asks for changes. */
  readonly verdict: 'comment' | 'changes';
  /** The review's own text. */
  readonly body: string;
  /** The notes on line ranges. */
  readonly notes: readonly ReviewNote[];
  /** The operation whose marker the review carries, so a retry posts no second one. */
  readonly operationId: string;
}

/** A review the forge holds: its id, its link and the forge id of each note, so a later reply goes into the note's thread. */
export interface PostedReview {
  /** The review's id on the forge. */
  readonly id: string;
  /** The review's link. */
  readonly url: string;
  /** Each note the forge placed, by its path, first line and last line, with its id; none when the forge put every note in the text instead. */
  readonly notes: readonly {
    readonly path: string;
    readonly start: number;
    readonly end: number;
    readonly id: string;
  }[];
}

/** A reply Edgar posts once per operation in the thread of a review note. */
export interface NoteReply {
  /** The repository the pull request goes into. */
  readonly repository: RepositoryName;
  /** The pull request's number. */
  readonly pull: number;
  /** The forge id of the note whose thread the reply goes into. */
  readonly note: string;
  /** What the reply says. */
  readonly body: string;
  /** The exact text that replaces the note's lines, offered as a one-click change, with no fence; empty deletes the lines. */
  readonly suggestion?: string;
  /** The operation whose marker the reply carries, so a retry posts no second one. */
  readonly operationId: string;
}

/** Replies Edgar posts in the threads of several review notes of one pull request, each once per its own operation id; the threads they close are marked resolved. */
export interface NoteReplies {
  /** The repository the pull request goes into. */
  readonly repository: RepositoryName;
  /** The pull request's number. */
  readonly pull: number;
  /** Each reply, with the note whose thread it goes into and its operation id. */
  readonly replies: readonly Omit<NoteReply, 'repository' | 'pull'>[];
}

/** Edgar's own review that asks for changes, withdrawn with a short message once its blockers are applied. */
export interface ReviewDismissal {
  /** The repository the pull request goes into. */
  readonly repository: RepositoryName;
  /** The pull request's number. */
  readonly pull: number;
  /** The review's id on the forge. */
  readonly review: string;
  /** Why it is withdrawn. */
  readonly message: string;
}

/** A check's verdict; a check with no conclusion yet is pending, one the forge could not report is unavailable, never passed, and one that finished without running its work, as one skipped by its trigger, is skipped: it neither fails nor proves anything. */
export type CheckVerdict = 'passed' | 'failed' | 'pending' | 'unavailable' | 'skipped';

/** One check run on a commit. */
export interface CheckRun {
  readonly id: string;
  readonly name: string;
  readonly verdict: CheckVerdict;
}

/** What CI reported about one check run on a commit, for a reader that judges whether the change was tested: its name and verdict, the report it wrote about itself, its annotations as `path:line: message` lines, and the end of its job's log when the check ran a job whose log the forge serves, else null, and `definedBy`, the path prefixes in the repository whose files define what the check runs and prints, such as a folder of CI workflow files, none when the check is defined outside the repository or the forge cannot tell. Every text is the forge's, bounded by the forge, and untrusted. */
export interface CheckEvidence {
  readonly name: string;
  readonly verdict: CheckVerdict;
  readonly report: string;
  readonly annotations: readonly string[];
  readonly log: string | null;
  readonly definedBy: readonly string[];
}

/** How git signs in to a forge's host to clone or fetch a private repository: the host, the user name, and the token, asked for at each call that reaches the host so a short-lived one is never stale. */
export interface GitAccess {
  readonly host: string;
  readonly username: string;
  readonly token: () => Promise<Result<Secret, ProviderError>>;
}

/** Pushes, opens pull requests ready for review and reads checks; Edgar never merges; a person always does. */
export interface Forge {
  /** The paths the forge itself reads as its own configuration, such as its workflow and code-owner files, which a review never changes in a person's pull request; optional, since a forge may read none. */
  readonly configuration?: readonly string[];
  /** How git signs in to the forge's host for private repositories; optional, since a forge may serve only public ones or let git in another way. */
  readonly git?: GitAccess;
  /** The commit a branch points at, or undefined when there is no such branch; how a lost answer is looked up. */
  readonly head: (
    repository: RepositoryName,
    branch: string,
    signal: AbortSignal,
  ) => Promise<Result<string | undefined, ProviderError>>;
  /** Creates a branch at a commit; an existing branch at that commit is success, at another commit a conflict. */
  readonly branch: (
    repository: RepositoryName,
    branch: string,
    sha: string,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** Commits files on a branch with the expected head; a moved branch is a conflict. */
  readonly commit: (
    request: CommitRequest,
    signal: AbortSignal,
  ) => Promise<Result<{ readonly sha: string }, ProviderError>>;
  /** A pull request by number, with its state on the forge's own word: merged only when the forge says it was merged. */
  readonly pull: (
    repository: RepositoryName,
    pull: number,
    signal: AbortSignal,
  ) => Promise<Result<PullRequest, ProviderError>>;
  /** The comments on a pull request and the reviews on it that ask for changes, written since a time, oldest first, with the ids a feeder of the same forge gives them; a forge that cannot list them leaves this out, and then nothing is read from its pull requests. */
  readonly comments?: (
    repository: RepositoryName,
    pull: number,
    since: Date,
    signal: AbortSignal,
  ) => Promise<Result<readonly FeedComment[], ProviderError>>;
  /** The repository's pull requests into one branch merged or closed since a time, newest first, read page by page back to that time, as far as the forge's page limit goes; optional, since not every forge can list them. */
  readonly closedPulls?: (
    request: ClosedPullsRequest,
    signal: AbortSignal,
  ) => Promise<Result<readonly ClosedPull[], ProviderError>>;
  /** The repository's open pull requests into any branch, oldest first, as far as the forge's page limit goes, and whether that is all of them; optional, since not every forge can list them. */
  readonly openPulls?: (
    repository: RepositoryName,
    signal: AbortSignal,
  ) => Promise<Result<OpenPulls, ProviderError>>;
  /** The files a pull request changes, each with its patch; optional, since not every forge serves patches. */
  readonly patches?: (
    repository: RepositoryName,
    pull: number,
    signal: AbortSignal,
  ) => Promise<Result<readonly FilePatch[], ProviderError>>;
  /** The open pull request from a head branch, so a retry after a crash opens no second one. */
  readonly findPull: (
    repository: RepositoryName,
    head: string,
    signal: AbortSignal,
  ) => Promise<Result<PullRequest | undefined, ProviderError>>;
  readonly open: (
    request: OpenRequest,
    signal: AbortSignal,
  ) => Promise<Result<PullRequest, ProviderError>>;
  readonly checks: (
    repository: RepositoryName,
    sha: string,
    signal: AbortSignal,
  ) => Promise<Result<readonly CheckRun[], ProviderError>>;
  readonly rerun: (
    repository: RepositoryName,
    check: string,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** The text a check run reports about itself, such as its failing lines; optional, since not every forge serves it. */
  readonly log?: (
    repository: RepositoryName,
    check: string,
    signal: AbortSignal,
  ) => Promise<Result<string, ProviderError>>;
  /** What CI reported on exactly this commit, one entry per check name, the newest run of each: each check's report, annotations and, for a check that ran tests in a job, the end of its log; optional, since not every forge serves more than pass or fail. */
  readonly evidence?: (
    repository: RepositoryName,
    sha: string,
    signal: AbortSignal,
  ) => Promise<Result<readonly CheckEvidence[], ProviderError>>;
  /** A commit's parents, first parent first, and its message, so a lost answer to a push can be told from someone else's push; optional, since not every forge can read a commit. */
  readonly commitOf?: (
    repository: RepositoryName,
    sha: string,
    signal: AbortSignal,
  ) => Promise<
    Result<{ readonly parents: readonly string[]; readonly message: string }, ProviderError>
  >;
  /** Whether a repository holds a commit, named by its full id or a short one of at least 7 hex digits: its full id when it does, undefined when the forge does not know it there; optional, since not every forge can tell. */
  readonly hasCommit?: (
    repository: RepositoryName,
    commit: string,
    signal: AbortSignal,
  ) => Promise<Result<string | undefined, ProviderError>>;
  /** Whether a repository is private, on the forge's own word, the same mark a pull request's `private` carries; optional, and text posted where the forge cannot tell is scrubbed as for a public one. */
  readonly repositoryPrivate?: (
    repository: RepositoryName,
    signal: AbortSignal,
  ) => Promise<Result<boolean, ProviderError>>;
  /** The repository one of the mount's items lives in, such as an issue, a pull request or an alert, read from its upstream id, or undefined when the id names none; optional, and an item no repository is known for counts as in a public one. */
  readonly repositoryOf?: (item: string) => RepositoryName | undefined;
  /** Whether the forge protects a branch, such as against force pushes or with required reviews; optional, since not every forge can tell. */
  readonly branchProtected?: (
    repository: RepositoryName,
    branch: string,
    signal: AbortSignal,
  ) => Promise<Result<boolean, ProviderError>>;
  /** Whether `commit` holds `ancestor`, as itself or a descendant; optional, since not every forge can compare commits. */
  readonly contains?: (
    repository: RepositoryName,
    ancestor: string,
    commit: string,
    signal: AbortSignal,
  ) => Promise<Result<boolean, ProviderError>>;
  /** Adds labels to a pull request, creating any the repository lacks; adding one it already has is success. Optional, since not every forge labels pull requests. */
  readonly label?: (
    repository: RepositoryName,
    pull: number,
    labels: readonly string[],
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** Asks the forge's own review of a pull request to review it, the way a person would ask, even on a commit it already reviewed; asking twice under one operation id writes once. Optional, since not every forge reviews pull requests on request. */
  readonly requestReview?: (
    repository: RepositoryName,
    pull: number,
    operation: string,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** Sets a pull request's body once per operation id: a body that already carries the operation's marker is success with no write. Optional, since not every forge edits pull requests. */
  readonly editBody?: (edit: BodyEdit, signal: AbortSignal) => Promise<Result<void, ProviderError>>;
  /** Posts a review with notes on line ranges once per operation id: a review that already carries the operation's marker is returned with no write. It comments or asks for changes, never approves. Optional, since not every forge reviews pull requests. */
  readonly review?: (
    request: ReviewRequest,
    signal: AbortSignal,
  ) => Promise<Result<PostedReview, ProviderError>>;
  /** Replies in a review note's thread once per operation id: a reply that already carries the operation's marker is returned with no write. Optional, since not every forge threads notes. */
  readonly replyNote?: (
    reply: NoteReply,
    signal: AbortSignal,
  ) => Promise<Result<{ readonly id: string; readonly url: string }, ProviderError>>;
  /** Replies in the threads of several review notes once per operation id each, as one review where the forge can, and marks each of those threads resolved; a note the forge no longer has gets none. Optional, since not every forge threads notes; without it each reply goes through `replyNote`. */
  readonly replyNotes?: (
    batch: NoteReplies,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** Withdraws Edgar's own review that asks for changes; a review that no longer asks for changes is success with no write. It never approves. Optional, since not every forge can withdraw a review. */
  readonly dismissReview?: (
    dismissal: ReviewDismissal,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** Closes an open pull request without merging it, as when the run that opened it ends without it; one already closed or merged is success with no write. Optional, since not every forge can close a pull request. */
  readonly close?: (
    repository: RepositoryName,
    pull: number,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** The text of a file, named by its path from the repository's root, on the repository's default branch, or undefined when no file of at most 1 MiB is there, such as a missing path or a folder; optional, since not every forge can read one. */
  readonly fileText?: (
    repository: RepositoryName,
    path: string,
    signal: AbortSignal,
  ) => Promise<Result<string | undefined, ProviderError>>;
  /** Marks a draft ready for review; a pull request already ready is success. */
  readonly ready: (
    repository: RepositoryName,
    pull: number,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
  /** Turns a pull request ready for review back into a draft; one already a draft is success; optional, since not every forge can. */
  readonly toDraft?: (
    repository: RepositoryName,
    pull: number,
    signal: AbortSignal,
  ) => Promise<Result<void, ProviderError>>;
}
