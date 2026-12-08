import { Announcement } from '../../src/card/announce';
import {
  err,
  callKey,
  defaultReviewLevel,
  fromThrowing,
  isBackground,
  ok,
  runId,
  type BodyEdit,
  type CallFailure,
  type CheckEvidence,
  type CheckRun,
  type ClosedPull,
  type ClosedPullsRequest,
  type OpenPulls,
  type CommitRequest,
  type OpenRequest,
  type EvidenceProvider,
  type FilePatch,
  type Forge,
  type OwedWrite,
  type Problem,
  type NoteReply,
  type ProviderError,
  type PullRequest,
  type Result,
  type ReviewDismissal,
  type ReviewLevel,
  type ReviewRequest,
  type SilenceReason,
} from '@edgar/core';
import type { Tables } from '@edgar/database';
import {
  Cancel,
  cardMove,
  deploySignal,
  Jump,
  pullSignal,
  type CardNaming,
  type LocalContext,
  type QueuedNotice,
  type Step,
  type Workflow,
} from '@edgar/engine';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import type {
  AskedQuestion,
  ClaimedChange,
  DecidedAnswer,
  CloseDecision,
  CardPorts,
  HeardPart,
  PartEnded,
  PartPull,
  PullPace,
  RunLimits,
  TreeFacts,
  WriterClaim,
} from '../../src/shared/ports';
import type { RevisePorts } from '../../src/conversation/revise';
import type { ThreadReply } from '../../src/conversation/thread';
import type { OtherCard, ProjectFacts, RunInput } from '../../src/shared/state';
import type { CheckExit } from '../../src/verdicts/verify';
import { replyJson } from '../../src/shared/reply';

/** The run every flow test drives. */
export const run = runId.parse('01900000-0000-7000-8000-000000000001');

/** The base commit and the commit the forge makes. */
export const base = 'a'.repeat(40);
export const made = 'b'.repeat(40);

/** A diff of the world's tree with a section for each of its changed paths, as git writes one. */
export const wholeDiff =
  'diff --git a/src/button.ts b/src/button.ts\n+  if (busy) return;\ndiff --git a/tests/button.test.ts b/tests/button.test.ts\n+  test();\n';

/**
 * The local commit the fake slot makes at a save.
 * @param count How many saves the run made, this one included.
 * @returns The commit's id.
 */
export function savedHead(count: number): string {
  return count.toString(16).padStart(40, 'e');
}

/** The pull request the fake forge opens. */
const pullUrl = 'https://example.com/octo/example/pull/7';

/** The tree port's refusal of a checkout that does not hold its base commit. */
const offBase: Problem & CallFailure = {
  code: 'error_checkout_off_base',
  kind: 'conflict',
  message: 'The checkout does not hold its base commit.',
  fix: 'none',
  retry: 'permanent',
  progress: 'not_sent',
};

/** A forge failure the fakes give where a test expects no call. */
export const unexpected: ProviderError = {
  code: 'error_unexpected',
  kind: 'internal',
  message: 'unexpected call',
  fix: 'none',
  retry: 'permanent',
  progress: 'refused',
  provider: 'fake',
  operation: 'fake',
  vendorCode: undefined,
  target: undefined,
  cause: undefined,
};

/** A database that never connects: local steps get a real transaction type and never query it. */
const database = new Kysely<Tables>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

/**
 * Runs a body as one of the run's local steps does, in a transaction of the database that never connects.
 * @param step The step's name.
 * @param body The body.
 * @returns What the body returns.
 */
export async function locally<T>(
  step: string,
  body: (context: LocalContext) => Promise<T>,
): Promise<T> {
  return database.transaction().execute((transaction) => body({ runId: run, step, transaction }));
}

/** Everything the fakes answer with and record; a test changes what it cares about. */
export interface World {
  project: ProjectFacts;
  replies: Record<string, string>;
  unasked: string[];
  writers: WriterClaim[];
  held: boolean | 'unread';
  editFailure: ProviderError | undefined;
  closed: {
    readonly number: number;
    readonly state: 'merged' | 'closed';
    readonly url: string;
    readonly mergeCommit?: string;
  };
  heard: unknown;
  pulls: unknown[];
  conflicts: readonly string[];
  readonly contents: Map<string, string>;
  /** What the package registries answer, by address, each answer queued and the last one kept; an address with none is a call no test expected. */
  readonly registry: Map<string, (() => Response)[]>;
  /** The addresses the dependency check asked the registries, in order. */
  readonly registryCalls: string[];
  onBase: CheckExit;
  baseline: CheckExit;
  verifyExit: CheckExit;
  tree: TreeFacts;
  readonly trees: Map<string, TreeFacts>;
  readonly treeFailures: string[];
  readonly offBase: string[];
  scan: Result<undefined, { readonly reason: string }>;
  readonly scanned: { readonly base: string; readonly paths: readonly string[] }[];
  secretPaths: readonly string[];
  readonly saves: { readonly message: string; readonly after: string }[];
  readonly staged: (readonly string[])[];
  save: Result<string, Problem & CallFailure> | undefined;
  history: readonly Pick<CommitRequest, 'message' | 'files'>[];
  protectsCheckoutHistory: boolean;
  /** What the checkout's ports did, in order: its takeover by a retry and each check run in it. */
  readonly checkout: string[];
  checks: CheckRun[][];
  commit: Result<{ readonly sha: string }, ProviderError>;
  heads: Map<string, string>;
  onMain: Set<string>;
  /** Which commit holds which other, each as `commit>ancestor`, as a later push holds the head it was made on. */
  readonly holds: Set<string>;
  /** The checks of one commit by its id, read in place of the batches for that commit. */
  readonly shaChecks: Map<string, CheckRun[]>;
  /** What the forge answers when asked what CI reported on a commit. */
  ciEvidence: Result<readonly CheckEvidence[], ProviderError>;
  open: PullRequest | undefined;
  privateRepository: boolean;
  drift:
    | {
        readonly from: string;
        readonly configuration: ProjectFacts['configuration'];
        readonly protected?: readonly string[];
        readonly approvals?: ProjectFacts['approvals'];
      }
    | undefined;
  readonly stored: Map<string, unknown>;
  readonly effects: Record<string, ((state: World) => void)[]>;
  readonly answers: unknown[];
  readonly owed: OwedWrite[];
  readonly toSource: string[];
  readonly asked: AskedQuestion[];
  readonly decided: DecidedAnswer[];
  closable: boolean;
  tolerates: boolean;
  replay: boolean;
  readonly silenced: CloseDecision[];
  readonly notified: { readonly key: string; readonly notice: QueuedNotice }[];
  readonly unfinished: string[];
  readonly log: string[];
  readonly commits: CommitRequest[];
  readonly drafts: OpenRequest[];
  readonly edits: BodyEdit[];
  readonly reviews: ReviewRequest[];
  /** What the forge answers a review post with when it fails; it posts when unset. */
  reviewFailure: ProviderError | undefined;
  readonly noteReplies: NoteReply[];
  noteReply: Result<void, ProviderError>;
  readonly dismissed: ReviewDismissal[];
  dismissal: Result<void, ProviderError>;
  pullHead: string | undefined;
  readonly labeled: { readonly number: number; readonly labels: readonly string[] }[];
  label: Result<void, ProviderError>;
  /** What the forge answers when asked for a pull request; the run's own pull request as it is now when unset. */
  pullRead: Result<PullRequest, ProviderError> | undefined;
  readonly reviewsAsked: {
    readonly repository: string;
    readonly number: number;
    readonly operation: string;
  }[];
  reviewAsked: Result<void, ProviderError>;
  /** What the forge answers when asked for a file's text on a default branch. */
  fileRead: Result<string | undefined, ProviderError>;
  fileOutages: number;
  readonly prompts: string[];
  parent: unknown;
  /** The pushes a revision or a review handed over to the run that opened the pull request, in order. */
  readonly handed: { readonly pushed: unknown }[];
  logTail: Result<string, ProviderError>;
  rerun: Result<void, ProviderError>;
  newRunOnRerun: boolean;
  readonly reran: Map<string, number>;
  emptyCommit: Result<{ readonly sha: string }, ProviderError> | undefined;
  readonly threads: ThreadReply[];
  readonly replied: Map<string, ThreadReply>;
  limits: RunLimits;
  paces: PullPace[];
  others: OtherCard[];
  claims: ClaimedChange[];
  /** What the forge answers when asked for the pull requests merged or closed lately. */
  closedPulls: Result<readonly ClosedPull[], ProviderError>;
  /** Each time the forge was asked for them: what was asked and whether it was background work, kept apart from the log, which the other tests read whole. */
  readonly closedReads: { readonly request: ClosedPullsRequest; readonly background: boolean }[];
  /** What the forge answers when asked for a repository's open pull requests, by repository; a repository not listed has none. */
  readonly openLists: Map<string, Result<Omit<OpenPulls, 'private'>, ProviderError>>;
  /** Each repository whose open pull requests the forge was asked for, and whether it was background work. */
  readonly openReads: { readonly repository: string; readonly background: boolean }[];
  /** Whether the forge says a repository is private with its open pull requests, by repository; a repository not listed is private. */
  readonly repositoryPrivates: Map<string, boolean>;
  /** What the forge answers when asked for one pull request by its number, before `pullRead`. */
  readonly pullReads: Map<number, Result<PullRequest, ProviderError>>;
  /** What the forge answers when asked whether one commit holds another, when set, in place of the world's commits. */
  containsFailure: ProviderError | undefined;
  /** What the forge answers when asked for a pull request's patches, when set, in place of the files kept for it. */
  patchFailure: ProviderError | undefined;
  /** The files of each closed pull request, with their patches, by number. */
  readonly patches: Map<number, readonly FilePatch[]>;
  /** The links of the pull requests the run's own card's runs opened, newest first. */
  family: readonly string[];
  /** The links among them a run of the card that has not ended still holds. */
  readonly liveFamily: Set<string>;
  /** The head Edgar last pushed to each of them, by link; one not listed has none stored. */
  readonly familyHeads: Map<string, string>;
  readonly started: { readonly project: string; readonly input: RunInput }[];
  readonly moves: { readonly project: string; readonly input: RunInput }[];
  movable: readonly string[];
  moveTaken: boolean;
  partPulls: PartPull[];
  /** The endings of this run's parts kept for it and not heard yet, which the next hearing takes. */
  heardParts: HeardPart[];
  /** How often the run read what its parts told it or how they stand. */
  partReads: number;
  /** Each ending this run told the run that planned its change. */
  readonly endedParts: PartEnded[];
  naming: CardNaming;
  readonly evidence: Map<string, EvidenceProvider>;
  keep: Result<Readonly<Record<string, string>>, Problem>;
  publicAddress: string | null;
  readonly kept: {
    readonly mount: string;
    readonly names: readonly string[];
    readonly take?: string;
  }[];
  now: Date;
  readonly admins: Set<string>;
  readonly levels: Map<string, ReviewLevel>;
}

/**
 * Builds a team member's bug card run with everything going well.
 * @returns The world.
 */
export function world(): World {
  return {
    project: {
      mount: 'github',
      repository: 'octo/example',
      defaultBranch: 'main',
      checks: [{ name: 'unit', run: 'bun test' }],
      ci: 'expected',
      signOff: false,
      labels: [],
      protected: [],
      neverEdit: [],
      notices: [],
      bugLabels: ['bug'],
      approvals: [],
      private: false,
      configuration: { checks: ['unit'] },
      analyze: false,
      allowInstalls: false,
      neighbours: [],
      stages: {},
      knobs: {
        growthRatio: 1.5,
        extraFiles: 2,
        bounceWithoutFindings: true,
        bounceReadsFirst: false,
        fullFirstReview: false,
      },
    },
    unasked: [],
    writers: [],
    held: false,
    editFailure: undefined,
    replies: {
      triage: JSON.stringify({ decision: 'work', reason: 'The button submits twice.', facts: [] }),
      plan: JSON.stringify({
        title: 'Submit the form once per click',
        type: 'bug-fix',
        paths: ['src/button.ts'],
        tests: ['submits once'],
        risk: 'low',
        riskReason: "Only the button's click handler changes",
        summary: 'Submit the form once per click.',
      }),
      implement: JSON.stringify({ test: { name: 'button', run: 'bun test tests/button.test.ts' } }),
      review: JSON.stringify({
        findings: [{ id: 'f1', path: 'src/button.ts', summary: 'Double submit on Enter.' }],
      }),
      bounce: JSON.stringify({
        upheld: [],
        dropped: [{ id: 'f1', kind: 'unreproduced', reason: 'Could not reproduce.' }],
        risk: 'low',
        riskReason: 'Only the click handler changes',
      }),
      fix: JSON.stringify({ changed: 'Ignored the second submit.' }),
      'ci-fix': JSON.stringify({ changed: 'Removed the unused variable.' }),
      vet: JSON.stringify({
        untested: [],
        risk: 'low',
        riskReason: 'The new test covers the only path that changed',
        verdict: 'ship',
      }),
    },
    closed: { number: 7, state: 'merged', url: pullUrl },
    pulls: [],
    conflicts: [],
    contents: new Map(),
    registry: new Map(),
    registryCalls: [],
    heard: {
      outcome: 'live',
      environment: 'production',
      fleets: [
        { fleet: 'east', commit: 'a'.repeat(40), deployedAt: '2026-01-05T08:00:00Z' },
        { fleet: 'west', commit: 'a'.repeat(40), deployedAt: '2026-01-05T09:30:00Z' },
      ],
    },
    onBase: { exitCode: 1, timedOut: false },
    baseline: { exitCode: 0, timedOut: false },
    verifyExit: { exitCode: 0, timedOut: false },
    tree: {
      recorded: ['src/button.ts', 'tests/button.test.ts'],
      changed: ['src/button.ts', 'tests/button.test.ts'],
      diffLines: 20,
      fingerprint: { kind: 'computed', value: 'tree-1' },
      text: 'diff --git a/src/button.ts b/src/button.ts\n+  if (busy) return;\n',
      hunks: [
        { path: 'src/button.ts', ranges: [{ start: 3, count: 0, added: '7a7a7a7a7a7a7a7a' }] },
      ],
    },
    trees: new Map(),
    treeFailures: [],
    offBase: [],
    scan: ok(undefined),
    scanned: [],
    secretPaths: [],
    saves: [],
    staged: [],
    save: undefined,
    history: [],
    protectsCheckoutHistory: true,
    checkout: [],
    checks: [
      [{ id: '1', name: 'build', verdict: 'pending' }],
      [{ id: '1', name: 'build', verdict: 'passed' }],
    ],
    commit: ok({ sha: made }),
    heads: new Map([['main', base]]),
    onMain: new Set(),
    holds: new Set(),
    shaChecks: new Map(),
    ciEvidence: ok([]),
    open: undefined,
    privateRepository: false,
    drift: undefined,
    stored: new Map(),
    effects: {},
    answers: [],
    closable: false,
    tolerates: false,
    replay: false,
    silenced: [],
    owed: [],
    toSource: [],
    asked: [],
    decided: [],
    notified: [],
    unfinished: [],
    log: [],
    commits: [],
    drafts: [],
    edits: [],
    reviews: [],
    reviewFailure: undefined,
    noteReplies: [],
    noteReply: ok(undefined),
    dismissed: [],
    dismissal: ok(undefined),
    pullHead: undefined,
    labeled: [],
    label: ok(undefined),
    pullRead: undefined,
    reviewsAsked: [],
    reviewAsked: ok(undefined),
    fileRead: ok('func buildImage() {\n  return push(image)\n}\n'),
    fileOutages: 0,
    prompts: [],
    parent: undefined,
    handed: [],
    logTail: ok('error: unused variable x'),
    rerun: ok(undefined),
    newRunOnRerun: true,
    reran: new Map(),
    emptyCommit: undefined,
    threads: [],
    replied: new Map(),
    limits: {
      maxAttempts: 3,
      maxRepairs: 3,
      ciWaitMinutes: 30,
      prsPerHour: 10,
      prsPerDay: 40,
      reviewPasses: 3,
      largeDiffLines: 200,
    },
    paces: [{ lastHour: 0, lastDay: 0, deadline: new Date('2026-01-03T03:04:05Z') }],
    others: [],
    claims: [],
    closedPulls: ok([]),
    closedReads: [],
    openLists: new Map(),
    openReads: [],
    repositoryPrivates: new Map(),
    pullReads: new Map(),
    containsFailure: undefined,
    patchFailure: undefined,
    patches: new Map(),
    family: [],
    liveFamily: new Set(),
    familyHeads: new Map(),
    started: [],
    moves: [],
    movable: [],
    moveTaken: false,
    partPulls: [],
    heardParts: [],
    partReads: 0,
    endedParts: [],
    naming: { filed: undefined, machine: false, from: 'github', tracker: 'github' },
    evidence: new Map(),
    keep: ok({}),
    publicAddress: null,
    kept: [],
    now: new Date('2026-01-02T03:04:05Z'),
    admins: new Set(),
    levels: new Map(),
  };
}

/**
 * Logs a call and answers it.
 * @param state The world.
 * @param entry The log entry.
 * @param value The answer.
 * @returns The answer, as a value.
 */
async function logged<T>(state: World, entry: string, value: T): Promise<Result<T, ProviderError>> {
  state.log.push(entry);
  return ok(value);
}

/**
 * The run's own pull request as the forge holds it now: the one it opened, or, for a run driven from a later step, an open draft.
 * @param state The world.
 * @returns The pull request.
 */
function ownPull(state: World): PullRequest {
  return (
    state.open ?? {
      number: 7,
      url: pullUrl,
      head: `edgar/${run}`,
      headSha: made,
      draft: true,
      state: 'open',
    }
  );
}

/**
 * Reads Edgar's own pull request as the forge has it now, at the head its branch has.
 * @param state The world.
 * @returns The pull request.
 */
function livePull(state: World): PullRequest {
  const pull = ownPull(state);
  return { ...pull, headSha: state.heads.get(pull.head) ?? pull.headSha };
}

/**
 * Answers the next batch of checks: each read takes one batch until the last, which stays.
 * @param state The world.
 * @returns The checks.
 */
function nextChecks(state: World): CheckRun[] {
  const batch = (state.checks.length > 1 ? state.checks.shift() : state.checks[0]) ?? [];
  if (!state.newRunOnRerun) return batch;
  return batch.map((check) => {
    const times = state.reran.get(check.id) ?? 0;
    return times === 0 ? check : { ...check, id: `${check.id}~${times}` };
  });
}

/**
 * The check run id a fake id stands for, without the rerun count the fake forge added.
 * @param id The id the forge answered.
 * @returns The id in the test's checks.
 */
function firstId(id: string): string {
  return id.split('~')[0] ?? id;
}

/**
 * A forge that answers from the world and logs each call.
 * @param state The world.
 * @returns The forge.
 */
function forge(state: World): Forge {
  return {
    configuration: ['.github/**', 'CODEOWNERS', '**/CODEOWNERS'],
    head: async (_repository, branch) =>
      logged(state, `forge:head:${branch}`, state.heads.get(branch)),
    branch: async (_repository, branch, sha) => {
      state.heads.set(branch, sha);
      return logged(state, 'forge:branch', undefined);
    },
    commit: async (request) => {
      state.log.push('forge:commit');
      state.commits.push(request);
      const answer =
        request.files.length === 0 && state.emptyCommit !== undefined
          ? state.emptyCommit
          : state.commit;
      if (answer.ok) state.heads.set(request.branch, answer.value.sha);
      return answer;
    },
    pull: async (_repository, number) =>
      state.pullReads.get(number) ?? state.pullRead ?? ok(livePull(state)),
    closedPulls: async (request, signal) => {
      state.closedReads.push({ request, background: isBackground(signal) });
      return state.closedPulls;
    },
    openPulls: async (repository, signal) => {
      state.openReads.push({ repository, background: isBackground(signal) });
      const listed = state.openLists.get(repository) ?? ok({ pulls: [], complete: true });
      const hidden = state.repositoryPrivates.get(repository) ?? true;
      return listed.ok ? ok({ ...listed.value, private: hidden }) : listed;
    },
    patches: async (_repository, number) =>
      state.patchFailure === undefined
        ? logged(state, `forge:patches:${number}`, state.patches.get(number) ?? [])
        : err(state.patchFailure),
    findPull: async (_repository, branch) =>
      logged(state, 'forge:findPull', state.open?.head === branch ? state.open : undefined),
    open: async (request) => {
      state.drafts.push(request);
      const opened = {
        number: 7,
        url: pullUrl,
        head: request.head,
        headSha: made,
        draft: false,
        state: 'open',
        private: state.privateRepository,
      } as const;
      state.open = opened;
      return logged(state, 'forge:open', opened);
    },
    checks: async (_repository, sha) => {
      const exact = state.shaChecks.get(sha);
      if (exact !== undefined) return logged(state, `forge:checks:${sha}`, exact);
      return logged(state, `forge:checks:${sha === base ? 'base' : 'head'}`, nextChecks(state));
    },
    evidence: async (_repository, sha) => {
      state.log.push(`forge:evidence:${sha}`);
      return state.ciEvidence;
    },
    rerun: async (_repository, check) => {
      const id = firstId(check);
      state.log.push(`forge:rerun:${id}`);
      if (state.rerun.ok) state.reran.set(id, (state.reran.get(id) ?? 0) + 1);
      return state.rerun;
    },
    log: async (_repository, check) => {
      state.log.push(`forge:log:${check}`);
      return state.logTail;
    },
    ready: async (repository) => {
      if (repository !== state.project.repository)
        return logged(state, `forge:ready:${repository}`, undefined);
      state.open = { ...ownPull(state), draft: false };
      return logged(state, 'forge:ready', undefined);
    },
    toDraft: async () => {
      state.open = { ...ownPull(state), draft: true };
      return logged(state, 'forge:toDraft', undefined);
    },
    close: async () => logged(state, 'forge:close', undefined),
    editBody: async (request) => {
      state.edits.push(request);
      if (state.editFailure !== undefined) return err(state.editFailure);
      return logged(state, 'forge:editBody', undefined);
    },
    contains: async (_repository, ancestor, commit) =>
      state.containsFailure !== undefined
        ? err(state.containsFailure)
        : logged(
            state,
            `forge:contains:${ancestor.slice(0, 7)}`,
            state.onMain.has(ancestor) || state.holds.has(`${commit}>${ancestor}`),
          ),
    label: async (_repository, number, labels) => {
      state.log.push('forge:label');
      state.labeled.push({ number, labels });
      return state.label;
    },
    requestReview: async (repository, number, operation) => {
      state.log.push('forge:requestReview');
      state.reviewsAsked.push({ repository, number, operation });
      return state.reviewAsked;
    },
    fileText: async (repository, path) => {
      state.log.push(`forge:fileText:${repository}:${path}`);
      if (state.fileOutages === 0) return state.fileRead;
      state.fileOutages -= 1;
      return err({ ...unexpected, kind: 'unavailable', retry: 'temporary' });
    },
    review: async (request) => {
      state.log.push('forge:review');
      if (state.reviewFailure !== undefined) return err(state.reviewFailure);
      const first = state.reviews.find((entry) => entry.operationId === request.operationId);
      if (first === undefined) state.reviews.push(request);
      const notes = (first ?? request).notes.map((note, index) => ({
        path: note.path,
        start: note.start,
        end: note.end,
        id: `${index + 1}`,
      }));
      return ok({ id: 'r1', url: `${pullUrl}#review-1`, notes });
    },
    replyNotes: async (batch) => {
      state.log.push('forge:replyNotes');
      if (!state.noteReply.ok) return state.noteReply;
      const { repository, pull } = batch;
      for (const reply of batch.replies)
        if (!state.noteReplies.some((entry) => entry.operationId === reply.operationId))
          state.noteReplies.push({ ...reply, repository, pull });
      return ok(undefined);
    },
    dismissReview: async (dismissal) => {
      state.log.push('forge:dismissReview');
      state.dismissed.push(dismissal);
      return state.dismissal;
    },
    replyNote: async (reply) => {
      state.log.push('forge:replyNote');
      if (!state.noteReply.ok) return state.noteReply;
      if (!state.noteReplies.some((entry) => entry.operationId === reply.operationId))
        state.noteReplies.push(reply);
      return ok({ id: `reply-${state.noteReplies.length}`, url: `${pullUrl}#reply` });
    },
  };
}

/**
 * The ports, faked over the world.
 * @param state The world.
 * @returns The ports.
 */
export function ports(state: World): CardPorts {
  return {
    stored: async (_context, step) =>
      state.stored.has(step) ? ok(state.stored.get(step)) : err(unexpected),
    project: async () =>
      ok(
        state.drift !== undefined && state.stored.has(state.drift.from)
          ? {
              ...state.project,
              configuration: state.drift.configuration,
              protected: [...(state.drift.protected ?? state.project.protected)],
              approvals: [...(state.drift.approvals ?? state.project.approvals)],
            }
          : state.project,
      ),
    owe: async (_context, write, to) => {
      state.log.push(`owe:${write.slot}`);
      state.owed.push(write);
      if (to === 'source') state.toSource.push(write.slot);
    },
    ask: async (_context, question) => {
      state.asked.push(question);
    },
    decide: async (_context, decided) => {
      state.decided.push(decided);
      state.answers.unshift({ answer: decided.optionId });
    },
    replay: async () => ok(state.replay),
    closable: async (_context, reason) => takes(state, reason),
    close: async (_context, decision) => {
      if (state.closable) state.silenced.push(decision);
      return state.closable;
    },
    notify: async (_context, sent, key) => {
      const notice = sent instanceof Announcement ? sent.words?.notice : sent;
      if (notice !== undefined) state.notified.push({ key, notice });
    },
    toldReady: async () =>
      state.notified.some(
        (entry) =>
          entry.key === 'pulls_ready' &&
          !(entry.notice.kind === 'pulls_ready' && entry.notice.draft === true),
      ),
    unfinished: async (_context, reason) => {
      state.unfinished.push(reason);
    },
    forges: new Map([['github', forge(state)]]),
    limits: state.limits,
    others: async () => state.others,
    claims: async () => state.claims,
    startPart: async (_context, part) => {
      state.log.push(`part:${part.project}`);
      state.started.push(part);
      return ok(undefined);
    },
    movable: async () => state.movable,
    move: async (_context, move) => {
      state.moves.push(move);
      return ok(state.movable.includes(move.project) && !state.moveTaken);
    },
    naming: async () => ok(state.naming),
    parts: async () => ok(state.partPulls),
    partsNow: async () => {
      state.partReads += 1;
      return state.partPulls;
    },
    endPart: async (_context, ended) => {
      state.endedParts.push(ended);
    },
    hearParts: async () => {
      state.partReads += 1;
      return state.heardParts.splice(0);
    },
    pace: async () => {
      state.log.push('pace');
      const pace = state.paces.length > 1 ? state.paces.shift() : state.paces[0];
      if (pace === undefined) throw new Error('the world has no pull request pace');
      return pace;
    },
    slot: async (_context, _repository, at) => {
      state.log.push(`slot:${at}`);
      return ok(`/slots/${run}`);
    },
    place: async (_context, _repository, head) => {
      state.log.push(`place:${head}`);
      return ok(`/slots/${run}`);
    },
    protectsCheckoutHistory: state.protectsCheckoutHistory,
    borrow: async () => {
      state.checkout.push('borrow');
      return ok(undefined);
    },
    checks: () => async () => {
      state.checkout.push('checks');
      return ok(state.verifyExit);
    },
    onBase: async () => {
      state.log.push('base:test');
      return ok(state.onBase);
    },
    baseline: () => async () => {
      state.log.push('base:check');
      return ok(state.baseline);
    },
    merge: async (_context, _repository, commits) => {
      state.log.push(`merge:${commits.head}:${commits.base}`);
      return ok({ path: `/slots/${run}`, conflicts: state.conflicts });
    },
    tree: async (slot) => {
      if (state.offBase.includes(slot.base)) return err(offBase);
      const failing = state.treeFailures.indexOf(slot.base);
      if (failing === -1) return ok(state.trees.get(slot.base) ?? state.tree);
      state.treeFailures.splice(failing, 1);
      return err(unexpected);
    },
    registry: async (url) => {
      state.registryCalls.push(url);
      const answers = state.registry.get(url) ?? [];
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer === undefined) throw new Error(`no registry answer for ${url}`);
      return answer();
    },
    read: async (_slot, path) =>
      ok(new TextEncoder().encode(state.contents.get(path) ?? `contents of ${path}`)),
    save: async (_slot, { message, after, paths }) => {
      state.saves.push({ message, after });
      state.staged.push(paths);
      return state.save ?? ok(savedHead(state.saves.length));
    },
    history: async (_slot, head) => {
      state.log.push(`history:${head}`);
      return ok(state.history);
    },
    scan: async (slot, paths) => {
      state.log.push('scan');
      state.scanned.push({ base: slot.base, paths });
      const secret = paths.some((path) => state.secretPaths.includes(path));
      return secret ? err({ reason: 'secrets' }) : state.scan;
    },
    evidence: state.evidence,
    sandbox: () => ({
      run: () => Promise.reject(new Error('unused')),
      [Symbol.asyncDispose]: async () => undefined,
    }),
    keep: async (_context, mount, files, take) => {
      state.log.push(`keep:${mount}`);
      const names = files.map((entry) => entry.name);
      state.kept.push({ mount, names, ...(take === undefined ? {} : { take }) });
      return state.keep;
    },
    missed: (_context, mount, failure) => {
      state.log.push(`missed:${mount}:${failure.code}`);
    },
    family: async () =>
      ok(
        state.family.map((url) => ({
          url,
          number: Number(url.split('/').at(-1)),
          ended: !state.liveFamily.has(url),
          head: state.familyHeads.get(url),
        })),
      ),
    unchecked: (_context, failure) => {
      state.log.push(`unchecked:${failure.code}`);
    },
    unheld: (_context, failure) => {
      state.log.push(`unheld:${failure.code}`);
    },
    unjudged: (_context, failure) => {
      state.log.push(`unjudged:${failure.code}`);
    },
    unkept: (_context, failure) => {
      state.log.push(`unkept:${failure.code}`);
    },
    unposted: (_context, failure) => {
      state.log.push(`unposted:${failure.code}`);
    },
    publicAddress: state.publicAddress,
    now: () => state.now,
    admin: async (_context, account) => ok(state.admins.has(account)),
    claimWriter: async () => {
      state.log.push('claimWriter');
      return state.writers.shift() ?? 'free';
    },
    pullHeld: async () => (state.held === 'unread' ? err(unexpected) : ok(state.held)),
    releaseWriter: async () => {
      state.log.push('releaseWriter');
    },
    handOver: async (_context, pushed) => {
      state.log.push(`handOver:${pushed.url}`);
      state.handed.push({ pushed });
    },
    reviewLevel: async (_context, account) => ok(state.levels.get(account) ?? defaultReviewLevel),
  };
}

/** Where a driven run ended: the steps it reached, the failure that stopped it, and the person wait it parked on. */
export interface Driven {
  readonly reached: readonly string[];
  readonly waiting: string | undefined;
  readonly failure:
    | (CallFailure & { readonly code?: string; readonly message?: string })
    | undefined;
  readonly cancelled?: Cancel['reason'];
}

/**
 * Runs one step the way the engine would; a later is answered by running the call again, and an agent or wait step first applies the next effect the test set for it.
 * @param state The world.
 * @param step The step.
 * @param input The parsed input.
 * @returns The step's result.
 */
async function runStep(
  state: World,
  step: Step<unknown, unknown>,
  input: unknown,
): Promise<Result<unknown, CallFailure>> {
  const context = { runId: run, step: step.name };
  const signal = new AbortController().signal;
  switch (step.kind) {
    case 'local':
      return database
        .transaction()
        .execute((transaction) => step.run({ ...context, transaction }, input));
    case 'remote': {
      const key = callKey.parse(`${step.target(input).length}`.padStart(64, 'c'));
      const first = await step.call(context, input, key, signal);
      return !first.ok && first.error.retry === 'temporary'
        ? step.call(context, input, key, signal)
        : first;
    }
    case 'agent': {
      state.effects[step.name]?.shift()?.(state);
      state.log.push(`agent:${step.name}`);
      const { prompt } = step.task(input);
      state.prompts.push(prompt);
      const text = state.replies[step.name] ?? '';
      const checked = shapeChecked.includes(step.name) ? undocumented(prompt, text) : [];
      const extra = checked.filter((field) => !state.unasked.includes(field));
      if (extra.length > 0)
        throw new Error(
          `the ${step.name} reply has fields its prompt never asks for: ${extra.join(', ')}`,
        );
      return ok({ text });
    }
    case 'wait':
      state.effects[step.name]?.shift()?.(state);
      if (step.on === 'person')
        return ok(
          step.signal === pullSignal && state.answers.length === 0
            ? state.pulls.shift()
            : state.answers.shift(),
        );
      return ok(step.signal === deploySignal ? state.heard : (state.pulls.shift() ?? state.closed));
    default:
      step satisfies never;
      throw new Error('unreachable');
  }
}

/** The agent steps whose fake replies must name only the fields their prompt's JSON documents, besides those a test lists in `unasked` to prove a field the real agent may still send is dropped or read: the review loop's, whose findings the revise gates and card.to-pr both decide on. */
const shapeChecked: readonly string[] = ['review', 'bounce'];

/**
 * Names the fields of a fake agent reply that the JSON its prompt documents never names, so no test feeds a step a reply shape the real agent is never asked for.
 * @param prompt The prompt the step sent.
 * @param text The fake reply.
 * @returns Each such field, none for a reply that is not JSON or a prompt that documents none.
 */
function undocumented(prompt: string, text: string): string[] {
  const shape = prompt.split('\n\n').find((part) => part.startsWith('Reply with one JSON object'));
  const parsed = replyJson(text);
  if (shape === undefined || !parsed.ok) return [];
  const keys = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (typeof value === 'object' && value !== null)
      for (const [key, inner] of Object.entries(value)) {
        keys.add(key);
        walk(inner);
      }
  };
  walk(parsed.value);
  return [...keys].filter((key) => !shape.includes(`"${key}"`));
}

/**
 * Tells whether a person wait also hears its pull request, as a held draft's question does, and a word on it is queued.
 * @param state The world.
 * @param step The wait.
 * @returns Whether it takes the queued word.
 */
function hears(state: World, step: Workflow['steps'][number]): boolean {
  return step.kind === 'wait' && step.signal === pullSignal && state.pulls.length > 0;
}

/**
 * Drives a run through a workflow's steps the way the engine does: each input stored as JSON, a jump followed to its target, a cancel ending the run, and a person wait with no answer left parked.
 * @param workflow The workflow.
 * @param state The world.
 * @param input The run input, or the input of the step it starts from.
 * @param from The step it starts from, as a run a worker takes up again; the first when left out.
 * @returns Where the run ended.
 */
export async function drive(
  workflow: Workflow,
  state: World,
  input: unknown,
  from?: string,
): Promise<Driven> {
  const reached: string[] = [];
  const names = workflow.steps.map((step) => step.name);
  let index = from === undefined ? 0 : names.indexOf(from);
  let value: unknown = input;
  while (index < workflow.steps.length) {
    const step = workflow.steps[index];
    if (step === undefined || reached.length > 300) throw new Error('the run did not end');
    const parsed = step.input.safeParse(value);
    if (!parsed.success) throw new Error(`step ${step.name} got an input it does not take`);
    state.stored.set(step.name, value);
    reached.push(step.name);
    if (
      step.kind === 'wait' &&
      step.on === 'person' &&
      state.answers.length === 0 &&
      !hears(state, step)
    )
      return { reached, failure: undefined, waiting: step.name };
    const result = await runStep(state, step, parsed.data);
    if (!result.ok) return { reached, failure: result.error, waiting: undefined };
    if (result.value instanceof Cancel)
      return { reached, failure: undefined, waiting: undefined, cancelled: result.value.reason };
    const jump: Jump<string, unknown> | undefined =
      result.value instanceof Jump ? result.value : undefined;
    const output = step.output.safeParse(jump === undefined ? result.value : jump.output);
    if (!output.success)
      throw new Error(`step ${step.name} returned an output it does not declare`);
    value = JSON.parse(JSON.stringify(output.data));
    index = jump === undefined ? index + 1 : names.indexOf(jump.goto);
  }
  return { reached, failure: undefined, waiting: undefined };
}

/**
 * The ports of the thread workflows, faked over the world: a reply is kept once per key, as the outbox keeps an owed write once.
 * @param state The world.
 * @returns The ports.
 */
export function threadPorts(state: World): RevisePorts {
  return {
    ...ports(state),
    comment: async (_context, reply) => {
      state.log.push(`reply:${reply.key}`);
      state.threads.push(reply);
      if (!state.replied.has(reply.key)) state.replied.set(reply.key, reply);
    },
    parent: async () => (state.parent === undefined ? err(unexpected) : ok(state.parent)),
    logTail: async (_mount, _repository, check) => {
      state.log.push(`forge:log:${check.name}`);
      return state.logTail;
    },
  };
}

/**
 * Tells whether the world's mount takes a close for a reason: any reason when it closes findings, and an accepted risk only when its scanner also tolerates risk.
 * @param state The world.
 * @param reason Why the close is made.
 * @returns Whether it takes the close.
 */
function takes(state: World, reason: SilenceReason): boolean {
  return state.closable && (reason !== 'accepted' || state.tolerates);
}

/**
 * Lists the stages a run moved its card to, each move that hands the card over as its stage and who it goes to, such as `waiting:requester`.
 * @param state The world.
 * @returns Each status write's stage, in order.
 */
export function moves(state: World): string[] {
  return state.owed
    .filter((write) => write.slot === 'status')
    .map((write) => {
      const json = fromThrowing(
        (): unknown => JSON.parse(write.desired),
        () => undefined,
      );
      const move = cardMove.safeParse(json.ok ? json.value : undefined);
      return move.success ? `${move.data.stage}:${move.data.assignee}` : write.desired;
    });
}
