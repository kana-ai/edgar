import {
  err,
  fence,
  ok,
  problem,
  untrusted,
  type CallFailure,
  type CheckRun,
  type Forge,
  type NoticePull,
  type Problem,
  type RepositoryName,
  type Result,
} from '@edgar/core';
import {
  Cancel,
  defaultRetryPolicy,
  defineLocalStep,
  defineRemoteStep,
  defineWorkflow,
  Jump,
  type LocalContext,
  type Step,
  type StepContext,
  type Workflow,
} from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { pullTitle } from '../card/body';
import {
  noneRanWhy,
  prose,
  pullLink,
  reviewDone,
  reviewDoneSummary,
  revisedText,
  reviewStopText,
  type HeldFor,
  type PullStanding,
  type RevisedOutcome,
} from '../shared/messages';
import { Plan } from '../card/plan';
import {
  card,
  dependencyVersions,
  fixPrompt,
  instructed,
  vetPrompt,
  voice,
} from '../shared/prompts';
import { emptyChange, forgeOf, pushed, pushFound } from '../card/push';
import {
  Asks,
  checkVerdict,
  commitId,
  Finding,
  Halt,
  handedRoundLimit,
  ProjectFacts,
  Proved,
  reask,
  Refused,
  Reviewable,
  Reviewed,
  RoundFacts,
  RunInput,
  Slotted,
  slotFacts,
  stop,
  Vetted,
  Vetting,
  VerifyFacts,
} from '../shared/state';
import { busyWait } from '../card/checks';
import { teamOnly } from '../card/guards';
import { moved } from '../card/tracker';
import { Announcement } from '../card/announce';
import { carried, Reply, reread } from '../shared/reply';
import { fencedComment, replyTo, ThreadInput, type ThreadPorts } from './thread';
import { runChecks } from '../verdicts/verify';
import {
  agentStep,
  carry,
  checksSeconds,
  idempotent,
  personWait,
  pushSeconds,
} from '../shared/define';
import { cardAgents, cardAnswers } from '../card/catalog';
import { afterFix, afterRound, FixAnswer } from '../card/loop';
import { cleared, heldOpen, unvetted, VetReply, vouched } from '../card/vetting';
import { blocking, recordedRuns } from '../verdicts/review';
import { gate, type ApprovableStage } from '../card/settings';
import { refused } from '../card/implement';
import { unjudged } from '../card/revet';
import { approvalSteps, roundSteps, verifyStep } from '../card/workflow';

/** How many times one revision answers its reviser's own question before it replies with what it did; nobody is asked. */
const ownAnswerLimit = 2;

/** Edgar's answer to its reviser's question, so the reviser decides instead of asking the person. */
const decideYourself =
  'Nobody is asked: decide this yourself. Take the reading that best fits the comment, the code and the card, make that change, put the point and the reading you took in "read", and set "unclear" to null.';

/** The agent card.revise runs; it names an AGENT.md in the workspace. */
export const reviseAgents = { revise: 'reviser' } as const satisfies Record<string, string>;

/** The ports card.revise uses: the thread's, plus the run it revises and a failing check's log. */
export interface RevisePorts extends ThreadPorts {
  /** Reads the input the revised run's `opened` step was stored with: its drafted state, with the card, the plan, the branch and the pull request. */
  readonly parent: (context: StepContext, runId: string) => Promise<Result<unknown, CallFailure>>;
  /** Reads the end of a failing check's log on the forge mount the repository is pushed through. */
  readonly logTail: (
    mount: string,
    repository: RepositoryName,
    check: CheckRun,
    signal: AbortSignal,
  ) => Promise<Result<string, CallFailure>>;
}

/** A team member's comment on a run's pull request or card; it always names the run it revises. */
const ReviseInput = ThreadInput.extend({ runId: z.string().min(1) });

/** What card.revise reads from the revised run; other keys are ignored, so a run from an older release still revises. */
const Parent = z.object({
  input: RunInput,
  plan: Plan,
  branch: z.string().min(1),
  pull: z.strictObject({
    number: z.int().min(1),
    url: z.string(),
    private: z.boolean().optional(),
  }),
  instructions: z.array(z.string()).optional(),
});

/** After the comment was taken: the revised run's card, plan, branch and pull request, the instructions people gave that run, which a state from before they were kept lacks, whether the pull request is a draft as the forge has it just after the push, absent before then, when that read failed, or for a state from before it was kept, and the project now. */
const Taken = z.strictObject({
  input: ReviseInput,
  card: RunInput,
  project: ProjectFacts,
  plan: Plan,
  branch: z.string().min(1),
  pull: Parent.shape.pull,
  instructions: z.array(z.string()).exactOptional(),
  draft: z.boolean().exactOptional(),
  reask,
});

/** In the checkout of the pull request's head, with the failing check the comment is about, and the reviser's questions so far. */
const Ready = Taken.extend({
  slot: slotFacts,
  failing: z.strictObject({ check: z.string(), tail: z.string().nullable() }).nullable(),
  talk: z.array(z.strictObject({ question: z.string(), answer: z.string() })),
  pending: z.string().nullable(),
});

const commentRef = z.string().min(1).max(290);

/** A point of a comment that reads two ways that would ship different code, with both readings. */
const Unclear = z.strictObject({
  point: prose(300),
  readings: z.tuple([prose(300), prose(300)]),
});

/** What the reviser replies: what it changed, answered, refused and noticed, what it left to Edgar, which a reply from before it was kept lacks, the readings it took of open points, and the one point that still reads two ways, or null; a reply from before this release has a free question instead. */
const ReviserReply = z.strictObject({
  done: z.array(z.strictObject({ comment: commentRef, change: prose(1000) })).max(50),
  answered: z.array(z.strictObject({ comment: commentRef, answer: prose(1000) })).max(50),
  refused: z
    .array(
      z.strictObject({
        comment: commentRef,
        point: prose(300).exactOptional(),
        reason: prose(1000),
      }),
    )
    .max(50),
  noticed: z.array(z.strictObject({ what: prose(300), where: prose(300) })).max(50),
  left: z
    .array(
      z.discriminatedUnion('action', [
        z.strictObject({
          comment: commentRef,
          point: prose(300),
          action: z.enum(['ready', 'draft', 'review', 'checks']),
        }),
        z.strictObject({
          comment: commentRef,
          point: prose(300),
          action: z.literal('card'),
          stage: Asks.shape.stage.unwrap(),
        }),
      ]),
    )
    .max(20)
    .exactOptional(),
  read: z
    .array(z.strictObject({ point: prose(300), as: prose(300) }))
    .max(10)
    .exactOptional(),
  unclear: Unclear.nullable().exactOptional(),
  question: prose(240).nullable().exactOptional(),
});

/** One check of the edits as the reply reads it: its name and verdict, whether it fails the same way on the base commit, and whether it is advisory. */
const RevisedCheck = z.strictObject({
  name: z.string(),
  verdict: checkVerdict,
  failsOnBase: z.literal(true).exactOptional(),
  advisory: z.literal(true).exactOptional(),
});

/** After the reviser answered without a question; the checks, the gates and the push fill in as they run, with the verifier's verdict on the revision, the findings review still upholds, its review rounds for the hand-over, why the review loop stopped short of clean, what refused the edits other than a failing check, the files of edits the gates held back, and the point that still read two ways past the answers Edgar gives, with both readings, or, in a state from before this release, the reviser's last question; a state from before the gates, or from before the files were kept, lacks them. */
const Revised = Ready.extend({
  said: ReviserReply.omit({ question: true, unclear: true }),
  verify: z
    .strictObject({
      verdict: z.enum(['passed', 'failed', 'pending', 'unavailable', 'no_checks', 'unproved']),
      checks: z.array(RevisedCheck),
    })
    .nullable(),
  head: commitId.nullable(),
  vetting: Vetting.exactOptional(),
  open: z.array(Finding).exactOptional(),
  stopped: z.string().min(1).max(2000).exactOptional(),
  refusal: z.strictObject({ code: z.string(), message: z.string() }).exactOptional(),
  unpushed: z.array(z.string().min(1)).max(100).exactOptional(),
  ran: VerifyFacts.exactOptional(),
  asked: prose(240).exactOptional(),
  unclear: Unclear.exactOptional(),
  rounds: z.array(RoundFacts).max(handedRoundLimit).exactOptional(),
});

/** What card.to-pr's gates read from the revised run; other keys are ignored. */
const GateParent = z.object(Slotted.shape);

/** What card.revise reads of the verdict the revised run keeps now: what no check proved and what an earlier revision's review left open; a run from before either was kept reads as none. */
const OpenParent = z.object({
  vetting: z.object(Vetting.pick({ untested: true, leftOpen: true }).partial().shape).optional(),
});

/** Why the bouncer of a revision's first round reads a finding an earlier revision left open. */
const recheckWhy =
  'An earlier revision was pushed with this finding left open by its review. Uphold it if it still holds in this change, or drop it with the reason it no longer does.';

/**
 * Places one left-open entry: the path it keeps, with its words up to that path as the summary; an entry stored before paths were kept has its path read back from its words, the repository's root when they were cut before it.
 * @param entry The left-open entry.
 * @returns Its path and summary.
 */
function placedOf(entry: { readonly what: string; readonly path?: string }) {
  const { what, path } = entry;
  if (path !== undefined) {
    const suffix = ` (${path})`;
    return { path, summary: what.endsWith(suffix) ? what.slice(0, -suffix.length) : what };
  }
  const read = /^(?<summary>.+) \((?<path>[^()]+)\)$/s.exec(what)?.groups;
  return { path: read?.path ?? '.', summary: read?.summary ?? what };
}

/**
 * Turns what an earlier revision's review left open into findings for the bouncer of this revision's first round, so a hold lifts only once they were checked again: each finding the review upheld, which the verdict also lists as untested, never a stop of the loop, rated major, as it held the push without blocking it, at the path it keeps.
 * @param raw The revised run's state.
 * @returns The findings, none when nothing is left open.
 */
function recheckOf(raw: unknown): z.infer<typeof Finding>[] {
  const parsed = OpenParent.safeParse(raw);
  const vetting = parsed.success ? parsed.data.vetting : undefined;
  const listed = new Set((vetting?.untested ?? []).map((entry) => entry.what));
  const open = (vetting?.leftOpen ?? []).filter((entry) => listed.has(entry.what));
  return open.map((entry, index) => ({
    id: `left-open-${index + 1}`,
    ...placedOf(entry),
    severity: 'major',
    why: recheckWhy,
  }));
}

/** What a person answers the reviser: the web app's text, or a reply comment from the intake. */
const PersonAnswer = z.union([
  z.object({ text: z.string().min(1) }),
  z.object({ body: z.string().min(1) }),
]);

const aboutChecks = /\b(ci|checks?|fail\w*|build|tests?|lint)\b/i;

/**
 * Takes a team member's comment: reads the run it revises and the project now; an outside author never revises.
 * @param ports The ports.
 * @param context The step's context.
 * @param input The comment.
 * @returns The taken state, or the stop.
 */
async function taken(
  ports: RevisePorts,
  context: LocalContext,
  input: z.infer<typeof ReviseInput>,
): Promise<Result<z.infer<typeof Taken>, CallFailure>> {
  const team = teamOnly({ input });
  if (!team.ok) return team;
  const raw = await ports.parent(context, input.runId);
  if (!raw.ok) return raw;
  const parent = Parent.safeParse(raw.value);
  if (!parent.success) return err(stop(problem(errors, 'error_flow_state_invalid')));
  const project = await ports.project(context);
  if (!project.ok) return project;
  const { plan, branch, pull, instructions = [] } = parent.data;
  const card = parent.data.input;
  return ok({ input, card, project: project.value, plan, branch, pull, instructions });
}

/**
 * Finds the failing check a comment is about: one it names, or the first failing one when it speaks of checks; with the end of its log, or null when the log could not be read.
 * @param ports The ports.
 * @param forge The forge.
 * @param state The taken state.
 * @param head The pull request's head.
 * @param signal Stops the reads.
 * @returns The check and its log's end, null when the comment is about none, or the failure.
 */
async function failingOf(
  ports: RevisePorts,
  forge: Forge,
  state: z.infer<typeof Taken>,
  head: string,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Ready>['failing'], CallFailure>> {
  const checks = await forge.checks(state.project.repository, head, signal);
  if (!checks.ok) return checks;
  const failed = checks.value.filter((check) => check.verdict === 'failed');
  const body = state.input.body.toLowerCase();
  const named = failed.find((check) => body.includes(check.name.toLowerCase()));
  const check = named ?? (aboutChecks.test(body) ? failed[0] : undefined);
  if (check === undefined) return ok(null);
  const tail = await ports.logTail(state.project.mount, state.project.repository, check, signal);
  return ok({ check: check.name, tail: tail.ok ? tail.value.slice(-4000) : null });
}

/**
 * Makes the run's checkout at the pull request's head as pushed now, and finds the failing check the comment is about.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The taken state.
 * @param signal Stops the reads.
 * @returns The ready state, or the failure.
 */
async function checkedOut(
  ports: RevisePorts,
  context: StepContext,
  state: z.infer<typeof Taken>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Ready>, CallFailure>> {
  const team = teamOnly(state);
  if (!team.ok) return team;
  const { mount, repository } = state.project;
  const forge = forgeOf(ports, mount);
  if (!forge.ok) return forge;
  const head = await forge.value.head(repository, state.branch, signal);
  if (!head.ok) return head;
  if (head.value === undefined)
    return err(stop(problem(errors, 'error_base_missing', { repository, branch: state.branch })));
  const path = await ports.slot(context, repository, head.value, signal);
  if (!path.ok) return path;
  const failing = await failingOf(ports, forge.value, state, head.value, signal);
  if (!failing.ok) return failing;
  const slot = { path: path.value, base: head.value };
  return ok({ ...state, slot, failing: failing.value, talk: [], pending: null });
}

/**
 * The revise prompt, which says Edgar commits and pushes the edits so the reply describes only the code, and that what Edgar's workflow does itself, such as marking the pull request ready, is left to it, never refused: the pull request, its plan, the failing check's log when the comment is about one, the instructions people gave the run that opened the pull request, which win over any earlier note, the reviser's earlier questions with their answers, the fenced comment and the card.
 * @param state The ready state.
 * @returns The prompt.
 */
export function revisePrompt(state: z.infer<typeof Ready>): string {
  const { failing, talk } = state;
  const asked = talk.map((entry) => `Q: ${entry.question}\nA: ${entry.answer}`).join('\n\n');
  return [
    'A team member commented on your pull request. Do what the comment asks in the checkout, each point as written and no wider. Edit files only: do not commit or push.',
    "Edgar checks, commits and pushes your edits itself. Say only what changed in the code and why: never how the edits are committed, pushed or checked, and never name Edgar's own parts, such as its engine, steps or runs.",
    `Pull request: ${state.pull.url}\nPlan it was made from: ${state.plan.summary}`,
    ...(failing === null
      ? []
      : [
          `The comment is about the failing check ${failing.check}.`,
          failing.tail === null
            ? 'Its log could not be read.'
            : fence(untrusted(failing.tail), `the end of the ${failing.check} log`),
        ]),
    ...instructed(
      state.instructions ?? [],
      'People answered questions about this card with these instructions, oldest first; follow them within the comment.',
    ),
    ...(talk.length === 0
      ? []
      : ['Your earlier questions and the answers:', fence(untrusted(asked), 'the answers')]),
    dependencyVersions,
    voice,
    'Reply with one JSON object: {"done": [{"comment": string, "change": string}], "answered": [{"comment": string, "answer": string}], "refused": [{"comment": string, "point": string, "reason": string}], "noticed": [{"what": string, "where": string}], "left": [{"comment": string, "point": string, "action": "ready" | "draft" | "review" | "checks" | "card", "stage"?: "working" | "waiting" | "testing" | "done"}], "read": [{"point": string, "as": string}], "unclear": null | {"point": string, "readings": [string, string]}}. "comment" is the comment id below. Set "unclear" only when a point reads two ways that would ship different code: "point" names it in a few words and "readings" gives both, each as a statement. For a point you read one way among several, put it in "read" with the reading you took. Never write a question.',
    'Put every point the comment asks for in exactly one list: done, answered, refused or left. For each point you did not do, "point" names it in a few words and "reason" says why.',
    'Edgar itself marks the pull request ready for review or back to a draft, asks for review, moves the card and runs the checks again, once its checks on your edits pass. Never refuse a point that asks for one of these: put it in "left", with "point" naming it in a few words, "action" saying which, and for a card move, "stage" saying where to.',
    `The comment's id: ${state.input.commentId}`,
    fencedComment(state.input),
    card({ input: state.card }),
  ].join('\n\n');
}

/**
 * Reads the reviser's reply: a question is answered by Edgar, who tells it to decide, up to `ownAnswerLimit` times; past that, edits it made go on to card.to-pr's gates with the open point stated in the reply as decided, and a reply with no edit goes to the thread saying what was unclear; edits go on to the gates, and a reply with none goes straight to the thread. Nobody is asked.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param reply The reviser's reply.
 * @returns The state for the question wait, a jump to the gates or the reply, the jump back to the reviser, or the failure.
 */
async function revised(
  ports: RevisePorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Ready>
    | Jump<'gated' | 'replied' | 'revise', z.infer<typeof Revised> | z.infer<typeof Ready>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'revise', Ready);
  if (!stored.ok) return stored;
  const read = reread('revise', reply, ReviserReply, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: parsed, state } = read.value;
  const { question, unclear, ...said } = parsed;
  const next = { ...state, said, verify: null, head: null };
  const open = unclear ?? undefined;
  const legacy = question ?? undefined;
  if (open === undefined && legacy === undefined)
    return ok(new Jump(said.done.length === 0 ? 'replied' : 'gated', next));
  const goto = said.done.length === 0 ? 'replied' : 'gated';
  if (state.talk.length >= ownAnswerLimit)
    return ok(
      new Jump(goto, open === undefined ? { ...next, asked: legacy } : { ...next, unclear: open }),
    );
  const asked =
    open === undefined ? (legacy ?? '') : `${open.point}: ${open.readings.join(' or ')}`;
  const talk = [...state.talk, { question: asked, answer: decideYourself }];
  return ok(new Jump('revise', { ...state, talk, pending: null }));
}

/**
 * Takes a person's answer to the reviser's question and runs the reviser again with it.
 * @param ports The ports.
 * @param context The step's context.
 * @param said The person's answer.
 * @returns The jump back to the reviser, or the failure.
 */
async function heard(
  ports: RevisePorts,
  context: LocalContext,
  said: z.infer<typeof PersonAnswer>,
): Promise<Result<Jump<'revise', z.infer<typeof Ready>>, CallFailure>> {
  const state = await carried(ports, context, 'question', Ready);
  if (!state.ok) return state;
  const text = 'text' in said ? said.text : said.body;
  const talk = [...state.value.talk, { question: state.value.pending ?? '', answer: text }];
  return ok(new Jump('revise', { ...state.value, talk, pending: null }));
}

/**
 * Runs the project's checks on the reviser's edits, as card.to-pr's verify does, and waits like it when another run holds their slot environment.
 * @param ports The ports.
 * @param state The revised state.
 * @param signal Stops the checks.
 * @returns The state with the outcome, or the wait for the slot environment.
 */
async function checked(
  ports: RevisePorts,
  state: z.infer<typeof Revised>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Revised>, CallFailure>> {
  const outcome = await runChecks(state.project.checks, ports.checks(state.slot), signal);
  const wait = busyWait(outcome.checks);
  if (wait !== undefined) return err(wait);
  const checks = outcome.checks.map(({ name, verdict }) => ({ name, verdict }));
  return ok({ ...state, verify: { verdict: outcome.verdict, checks } });
}

/**
 * Whether the checks let the edits be pushed: all passed, none ran, or those that ran proved nothing, none of which is a failure; edits pushed without proof are never worded or handed over as checked, as `outcomeOf` and `handed` say.
 * @param state The revised state.
 * @returns True when the push may go ahead.
 */
function pushable(state: z.infer<typeof Revised>): boolean {
  if (state.refusal !== undefined) return false;
  const verdict = state.verify?.verdict;
  return verdict === 'passed' || verdict === 'no_checks' || verdict === 'unproved';
}

/**
 * Each point of the comment not done: the reviser's refusals, named by their point when it gave one, each finding the review still upholds, and why the review loop stopped short of clean.
 * @param state The revised state.
 * @returns One line each, with its reason.
 */
function notDoneOf(state: z.infer<typeof Revised>): string[] {
  const refusals = state.said.refused.map((entry) =>
    entry.point === undefined ? entry.reason : `${entry.point}: ${entry.reason}`,
  );
  const open = (state.open ?? []).map(
    (finding) =>
      `${finding.summary.replace(/[.!?]+$/, '')} in ${finding.path}, which my review still upholds`,
  );
  const stopped =
    state.stopped === undefined ? [] : [`My review stopped short of clean: ${state.stopped}`];
  return [...refusals, ...open, ...stopped];
}

/**
 * Pushes the edits to the pull request's branch with card.to-pr's commit, after the same credential scan, saying only part was applied when any point was not done; edits the checks refused are not pushed, and edits that leave no change push nothing, so the reply says no change was made.
 * @param ports The ports.
 * @param state The checked state.
 * @param signal Stops the call.
 * @returns The state with the new head, or the failure.
 */
async function committed(
  ports: RevisePorts,
  state: z.infer<typeof Revised>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Revised>, CallFailure>> {
  if (!pushable(state)) return ok(state);
  const message =
    notDoneOf(state).length === 0
      ? 'Apply the changes asked for in review'
      : 'Apply part of the changes asked for in review';
  const head = await pushed(ports, state, message, signal);
  if (head.ok) return ok(await standing(ports, { ...state, head: head.value.head }, signal));
  return emptyChange(head.error) ? ok(state) : head;
}

/**
 * Reads whether the pull request is a draft just after the push, as a person may have changed it while the revision ran, so the reply says truly how it stands; a read that fails leaves it unknown, and the reply claims neither.
 * @param ports The ports.
 * @param state The revised state after the push.
 * @param signal Stops the read.
 * @returns The state with the pull request's draft state, or without one when it could not be read.
 */
async function standing(
  ports: RevisePorts,
  state: z.infer<typeof Revised>,
  signal: AbortSignal,
): Promise<z.infer<typeof Revised>> {
  const { draft: _draft, ...unknown } = state;
  const forge = forgeOf(ports, state.project.mount);
  if (!forge.ok) return unknown;
  const pull = await forge.value.pull(state.project.repository, state.pull.number, signal);
  return pull.ok ? { ...unknown, draft: pull.value.draft } : unknown;
}

/**
 * Looks up a push whose answer was lost: the branch moved off the checkout's commit, or it did not.
 * @param ports The ports.
 * @param context The step's context.
 * @param signal Stops the read.
 * @returns The state with the head, absent, or the failure.
 */
async function commitFound(
  ports: RevisePorts,
  context: StepContext,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Revised> | 'absent', CallFailure>> {
  const state = await carried(ports, context, context.step, Revised);
  if (!state.ok) return state;
  const head = await pushFound(ports, state.value, signal);
  if (!head.ok) return head;
  if (head.value === 'absent') return ok('absent');
  return ok(await standing(ports, { ...state.value, head: head.value.head }, signal));
}

/**
 * Gives the reviser's edits to card.to-pr's gates as the run that opened the pull request sees its change: its plan, card, approvals and instructions, with the comment as the newest instruction, in the revision's checkout, read against the pull request's head, with no review round yet, what an earlier revision's review left open for the first round to check again, and no test of its own; edits that leave no change, or touch a protected path, are refused here, before any agent reads them, since nothing could push them.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The revised state.
 * @param signal Stops the read of the tree.
 * @returns The state verify starts from, the refusal, or the stop for a revised run whose state cannot be read.
 */
async function gated(
  ports: RevisePorts,
  context: StepContext,
  state: z.infer<typeof Revised>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Proved> | z.infer<typeof Refused>, CallFailure>> {
  const raw = await ports.parent(context, state.input.runId);
  if (!raw.ok) return raw;
  const parent = GateParent.safeParse(raw.value);
  if (!parent.success) return err(stop(problem(errors, 'error_flow_state_invalid')));
  const {
    extraRound: _extraRound,
    basePassed: _basePassed,
    stopped: _stopped,
    ...kept
  } = parent.data;
  const recheck = recheckOf(raw.value);
  const slotted: z.infer<typeof Slotted> = {
    ...kept,
    project: state.project,
    slot: state.slot,
    failures: [],
    rounds: [],
    instructions: [...kept.instructions, state.input.body],
    ...(recheck.length === 0 ? {} : { recheck }),
  };
  const tree = await ports.tree(state.slot, signal);
  if (!tree.ok) return tree;
  const { changed } = tree.value;
  if (changed.length === 0) return ok(refused(slotted, problem(errors, 'error_change_empty')));
  return ok({ ...slotted, test: null, proof: 'not_a_bug' });
}

/** One check a revised state keeps: its name and verdict, whether it fails the same way on the base commit, and whether it is advisory. */
type KeptCheck = z.infer<typeof RevisedCheck>;

/**
 * Keeps each check's name and verdict, with whether it fails the same way on the base commit and whether it is advisory, so the reply never counts those as failing the edits.
 * @param checks The checks verify ran.
 * @returns The checks the revised state keeps.
 */
function keptChecks(
  checks: readonly z.infer<typeof Reviewable>['verify']['checks'][number][],
): KeptCheck[] {
  return checks.map(({ name, verdict, failsOnBase, advisory }) => ({
    name,
    verdict,
    ...(failsOnBase === true ? { failsOnBase } : {}),
    ...(advisory === true ? { advisory } : {}),
  }));
}

/**
 * Reads verify's outcome: passed goes on to review, or, once the review loop stopped short of clean, straight to the verifier, since verify just ran on the tree the push sends; a refusal goes to the thread with nothing pushed, each check's verdict kept with whether it fails on the base commit or is advisory, and the refusal kept when it is not a failing check.
 * @param ports The ports.
 * @param context The step's context.
 * @param outcome Verify's outcome.
 * @returns The state for review, the jump to the verifier's gate or to the reply, or the failure.
 */
async function gateChecked(
  ports: RevisePorts,
  context: LocalContext,
  outcome: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<
  Result<
    | z.infer<typeof Reviewable>
    | Jump<'stage-vet', z.infer<typeof Reviewed>>
    | Jump<'replied', z.infer<typeof Revised>>,
    CallFailure
  >
> {
  if (!('refusal' in outcome)) {
    if (outcome.stopped === undefined) return ok(outcome);
    const { diff: _diff, delta: _delta, fixedPaths: _fixedPaths, ...verified } = outcome;
    return ok(new Jump('stage-vet', verified));
  }
  const state = await carried(ports, context, 'gated', Revised);
  if (!state.ok) return state;
  const { refusal } = outcome;
  if (refusal.code === 'error_change_empty') return ok(new Jump('replied', state.value));
  const verify = {
    verdict: outcome.verify?.verdict ?? 'failed',
    checks: keptChecks(outcome.verify?.checks ?? []),
  };
  return ok(new Jump('replied', { ...state.value, verify, refusal }));
}

/**
 * Decides after a review round of the revision with card.to-pr's own decision: the fixer, verify again, or the verifier; a loop that stopped short of clean also goes to the verifier, with why it stopped, so the push is held for a person and the reply names it as not done, unless the review still blocks the change, which pushes nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The jump to the fixer, verify, the verifier's gate or the reply, or the failure.
 */
async function gateDecided(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<
  Result<
    | Jump<'fix' | 'stage-vet', z.infer<typeof Reviewed>>
    | Jump<'verify', z.infer<typeof Proved>>
    | Jump<'replied', z.infer<typeof Revised>>,
    CallFailure
  >
> {
  const next = afterRound(ports, state);
  switch (next.kind) {
    case 'fix':
      return ok(new Jump('fix', next.state));
    case 'verify':
      return ok(new Jump('verify', next.state));
    case 'clean':
      return ok(new Jump('stage-vet', next.state));
    case 'stuck': {
      const stuck = { ...next.state, stopped: next.reason };
      const blocked = blockOf(stuck);
      if (blocked === undefined) return ok(new Jump('stage-vet', stuck));
      return heldRevision(ports, context, stuck, problem(errors, blocked));
    }
    default:
      next satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Says why the review still blocks a revision it stopped on, if it does: its last round could not read the change, or still upholds a blocker, as every finding a reviewer did not rate counts.
 * @param state The reviewed state.
 * @returns The problem's code, or undefined when the push may go on, held.
 */
function blockOf(
  state: z.infer<typeof Reviewed>,
): 'error_review_unread' | 'error_review_blocked' | undefined {
  const last = state.rounds.at(-1);
  if (last === undefined) return undefined;
  if (last.unreviewed !== null) return 'error_review_unread';
  return last.upheld.some(blocking) ? 'error_review_blocked' : undefined;
}

/**
 * The revised state for edits the gates hold back before any push, as a review that still blocks them, a protected path or a person's stop: what verify ran, the findings review upholds, why the loop stopped, the refusal the reply names, and the files the edits change, which the ending names as not pushed.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param refusal Why nothing is pushed.
 * @returns The jump to the reply, or the failure.
 */
async function heldRevision(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
  refusal: Problem,
): Promise<Result<Jump<'replied', z.infer<typeof Revised>>, CallFailure>> {
  const stored = await carried(ports, context, 'gated', Revised);
  if (!stored.ok) return stored;
  return ok(
    new Jump('replied', {
      ...stored.value,
      verify: { verdict: state.verify.verdict, checks: keptChecks(state.verify.checks) },
      open: state.rounds.at(-1)?.upheld ?? [],
      ...(state.stopped === undefined ? {} : { stopped: state.stopped }),
      refusal: { code: refusal.code, message: refusal.message },
      unpushed: (state.rounds.at(-1)?.changedPaths ?? []).slice(0, 100),
    }),
  );
}

/**
 * Reads the fixer's answer with card.to-pr's own decision: fixes go back to verify and the next review round; a refusal keeps the fixer's edits, so verify runs once more on exactly the tree the push sends before the verifier, with why the loop stopped, unless the review still blocks the change, which pushes nothing.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The fixer's reply.
 * @returns The jump to verify, the jump back to the fixer for a reply that does not match, the jump to the reply, or the failure.
 */
async function gateFixed(
  ports: RevisePorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | Jump<'verify', z.infer<typeof Proved>>
    | Jump<'fix', z.infer<typeof Reviewed>>
    | Jump<'replied', z.infer<typeof Revised>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'fix', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const next = afterFix(read.value.state, read.value.value);
  if (next.kind === 'verify') return ok(new Jump('verify', next.state));
  const stuck = { ...next.state, stopped: next.reason };
  const blocked = blockOf(stuck);
  if (blocked !== undefined) return heldRevision(ports, context, stuck, problem(errors, blocked));
  const { verify: _verify, ...proved } = stuck;
  return ok(new Jump('verify', proved));
}

/**
 * Starts the verifier with card.to-pr's vet gate, which asks a person first only when the project asks approval before it and the run that opened the pull request never got one; a fix that touched a protected path is refused here, in the thread, since no push could send it; with the vet stage turned off, the push goes on to card.to-pr's clearance with the plan's risk, held when anything is left open.
 * @param ports The ports.
 * @param context The step's context, whose transaction a question joins.
 * @param state The reviewed state.
 * @returns The jump to the verifier, the state the approval waits with, the jump to the push, the hold or the reply, or the failure.
 */
async function vetStarted(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<
  Result<
    | z.infer<typeof Reviewed>
    | Jump<ApprovableStage, z.infer<typeof Reviewed>>
    | Jump<'commit' | 'replied' | 'hold', z.infer<typeof Revised> | z.infer<typeof Vetted>>,
    CallFailure
  >
> {
  const started = await gate(ports, context, 'vet', state);
  if (started !== undefined) return ok(started);
  const { reask: _reask, ...reviewed } = state;
  return clearedRevision(ports, context, reviewed, unvetted(reviewed));
}

/**
 * Reads the verifier's verdict on the revision and gives it to card.to-pr's clearance.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The verifier's reply.
 * @returns The jump to the push, the hold or the reply, the jump back to the verifier for a reply that does not match, or the failure.
 */
async function gateVetted(
  ports: RevisePorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | Jump<'vet', z.infer<typeof Reviewed>>
    | Jump<'commit' | 'replied' | 'hold', z.infer<typeof Revised> | z.infer<typeof Vetted>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'vet', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('vet', reply, VetReply, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { state, value } = read.value;
  const vetting = vouched(value, recordedRuns(state, state.stopped === undefined));
  return clearedRevision(ports, context, state, vetting);
}

/**
 * Passes the revision through card.to-pr's own clearance before the push, with the verdict held when the review left anything open: a project whose approvals ask a person before the branch or the pull request asks again for the revision, since a comment is not that approval, and waits; otherwise the push goes on.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The reviewed state.
 * @param vetting The verifier's verdict, or the one with the vet stage off.
 * @returns The jump to the push, to the hold with the question asked, or to the reply for a replay, or the failure.
 */
async function clearedRevision(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
  vetting: z.infer<typeof Vetting>,
): Promise<
  Result<
    Jump<'commit' | 'replied' | 'hold', z.infer<typeof Revised> | z.infer<typeof Vetted>>,
    CallFailure
  >
> {
  const held = heldOpen(vetting, state, state.stopped);
  const next = await cleared(ports, context, { ...state, vetting: replyOf(held) });
  if (!next.ok) return next;
  if (!(next.value instanceof Jump)) return ok(new Jump('hold', next.value));
  const revised = await judgedRevision(ports, context, state, held);
  if (!revised.ok) return revised;
  return ok(new Jump(next.value.goto === 'ended' ? 'replied' : 'commit', revised.value));
}

/**
 * The verdict as card.to-pr's clearance reads it: a hold always names its question and the answer recommended.
 * @param vetting The verdict.
 * @returns The verdict as a verifier's reply.
 */
function replyOf(vetting: z.infer<typeof Vetting>): z.infer<typeof VetReply> {
  const { leftOpen: _leftOpen, question, recommendation, ...rest } = vetting;
  if (rest.verdict === 'ship')
    return {
      ...rest,
      verdict: 'ship',
      ...(question === undefined ? {} : { question }),
      ...(recommendation === undefined ? {} : { recommendation }),
    };
  return {
    ...rest,
    verdict: 'hold',
    question: question ?? 'A reviewer checks this change before the merge.',
    recommendation: recommendation ?? 'stop',
  };
}

/**
 * The verify prompt of a revision: a loop that stopped short of clean keeps the fixer's edits, so the tree the push sends is not the one its last round read, and runs recorded there lift nothing.
 * @param state The reviewed state.
 * @returns The prompt.
 */
function revisionVetPrompt(state: z.infer<typeof Reviewed>): string {
  return vetPrompt(state, state.stopped === undefined);
}

/** What card.revise reads of whether anybody was told of the revised run's pull request yet; a run from before this was kept was told when it opened. */
const ToldParent = z.object({ unannounced: z.boolean().exactOptional() });

/**
 * Where the card goes back to after the revision's question: review once the revised run's pull request was announced, as `Announcement.resting` says, and working while it is a draft nobody was told of.
 * @param ports The ports.
 * @param context The step's context.
 * @returns The announcement that moves it to review, or working, or the failure of a read.
 */
async function stageOf(
  ports: RevisePorts,
  context: LocalContext,
): Promise<Result<Announcement | 'working', CallFailure>> {
  const taken = await carried(ports, context, 'slot', Taken);
  if (!taken.ok) return taken;
  const parent = await ports.parent(context, taken.value.input.runId);
  if (!parent.ok) return parent;
  const read = ToldParent.safeParse(parent.value);
  const announced = !read.success || read.data.unannounced !== true;
  return ok(Announcement.resting(announced) ?? 'working');
}

/**
 * Follows a person's answer to the question card.to-pr's clearance asked before the revision's push, first moving the card back from the wait the question moved it to, to the stage it rests in while the revised run waits, and back to Edgar from the person it was handed to: ship pushes it with the verdict it was asked about; stop pushes nothing and says so in the comment's thread.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns The jump to the push or to the reply, or the failure.
 */
async function releasedRevision(
  ports: RevisePorts,
  context: LocalContext,
  answer: z.infer<(typeof cardAnswers)['hold']>,
): Promise<Result<Jump<'commit' | 'replied', z.infer<typeof Revised>>, CallFailure>> {
  const state = await carried(ports, context, 'hold', Vetted);
  if (!state.ok) return state;
  const stage = await stageOf(ports, context);
  if (!stage.ok) return stage;
  const { vetting, claimed: _claimed, ...reviewed } = state.value;
  await moved(ports, context, reviewed, stage.value, 'edgar');
  if (answer.answer === 'stop')
    return heldRevision(ports, context, reviewed, problem(errors, 'error_revision_stopped'));
  const revised = await judgedRevision(ports, context, reviewed, vetting);
  return revised.ok ? ok(new Jump('commit', revised.value)) : revised;
}

/**
 * The revised state after the gates: what verify ran on the tree the push sends, the verdict the push goes with, the findings the review still upholds, and why the loop stopped.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param vetting The verdict, held already for what the review left open.
 * @returns The state for the push, or the failure.
 */
async function judgedRevision(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
  vetting: z.infer<typeof Vetting>,
): Promise<Result<z.infer<typeof Revised>, CallFailure>> {
  const stored = await carried(ports, context, 'gated', Revised);
  if (!stored.ok) return stored;
  return ok({
    ...stored.value,
    verify: { verdict: state.verify.verdict, checks: keptChecks(state.verify.checks) },
    ran: state.verify,
    vetting,
    open: state.rounds.at(-1)?.upheld ?? [],
    ...(state.stopped === undefined ? {} : { stopped: state.stopped }),
    ...handedRounds(state.rounds),
  });
}

/**
 * The review rounds a revision hands over with its push, the newest kept, lean as `lean` says: none when it reviewed nothing.
 * @param rounds The revision's review rounds.
 * @returns The rounds to hand over, or nothing.
 */
function handedRounds(rounds: readonly z.infer<typeof RoundFacts>[]): {
  readonly rounds?: z.infer<typeof RoundFacts>[];
} {
  if (rounds.length === 0) return {};
  return { rounds: rounds.slice(-handedRoundLimit).map(lean) };
}

/**
 * A review round as a revision hands it over: without the lines it changed, and each finding without why it matters or the code it suggests, which nothing after the hand-over reads.
 * @param round The round.
 * @returns The round to hand over.
 */
function lean({ hunks: _hunks, ...round }: z.infer<typeof RoundFacts>): z.infer<typeof RoundFacts> {
  const bare = ({ why: _why, suggestion: _suggestion, ...finding }: z.infer<typeof Finding>) =>
    finding;
  return {
    ...round,
    upheld: round.upheld.map(bare),
    dropped: round.dropped.map(({ finding, ...drop }) => ({ ...drop, finding: bare(finding) })),
    ...(round.personChecks === undefined ? {} : { personChecks: round.personChecks.map(bare) }),
  };
}

/**
 * Hands a push to the run that opened the pull request, found by the pull request, with the verifier's verdict, what verify ran on the pushed tree, the revision's review rounds and what the comment asked Edgar to do itself, so that run waits for CI on the pushed head and decides afresh from what ran on it and what was asked; a push from before the gates hands over no checks and a verdict held for a person; a comment that asks Edgar to run the checks again hands none, so they run again; nothing pushed hands over only what was asked, at the head the revision read, with a verdict that adds no hold; nothing pushed and nothing asked, or a reviser that still asks, hands nothing over.
 * @param ports The ports.
 * @param context The step's context, whose transaction the hand-over joins.
 * @param outcome The replied state, or the halt.
 * @returns The same outcome.
 */
async function handed(
  ports: RevisePorts,
  context: LocalContext,
  outcome: z.infer<typeof Revised> | z.infer<typeof Halt>,
): Promise<Result<z.infer<typeof Revised> | z.infer<typeof Halt>, CallFailure>> {
  if ('halt' in outcome) return ok(outcome);
  const asks = asksOf(outcome.said.left ?? []);
  const asking = Object.keys(asks).length > 0;
  const unsettled = outcome.asked !== undefined || outcome.unclear !== undefined;
  if (outcome.head === null && (!asking || unsettled)) return ok(outcome);
  const { number, url } = outcome.pull;
  const vetting = outcome.head === null ? untouched : (outcome.vetting ?? unjudged);
  const { ran } = outcome;
  await ports.handOver(context, {
    repository: outcome.project.repository,
    number,
    state: 'pushed',
    url,
    head: outcome.head ?? outcome.slot.base,
    vetting,
    ...(ran === undefined || asks.checks === true ? {} : { verify: ran }),
    ...(asking ? { asks } : {}),
    ...(outcome.head === null || outcome.rounds === undefined ? {} : { rounds: outcome.rounds }),
  });
  return ok(outcome);
}

/** The verdict a hand-over that pushed nothing goes with: it adds no hold and no risk, so the run keeps its own. */
const untouched: z.infer<typeof Vetting> = {
  untested: [],
  risk: 'low',
  riskReason: 'No code changed with this comment.',
  verdict: 'ship',
};

/**
 * What the points the reviser left to Edgar ask the run that opened the pull request to do; of a ready and a draft, the later one wins.
 * @param left The points left to Edgar.
 * @returns What they ask.
 */
function asksOf(left: NonNullable<z.infer<typeof ReviserReply>['left']>): z.infer<typeof Asks> {
  return left.reduce<z.infer<typeof Asks>>((asks, point) => {
    switch (point.action) {
      case 'ready':
      case 'draft':
        return { ...asks, mark: point.action };
      case 'review':
        return { ...asks, review: true };
      case 'checks':
        return { ...asks, checks: true };
      case 'card':
        return { ...asks, stage: point.stage };
      default:
        point satisfies never;
        throw new Error('unreachable');
    }
  }, {});
}

/**
 * Why a pushed revision is held, by where the hold came from: the findings its review left open, which the hold also lists as untested, whether the review only stopped short of clean, what the verifier listed besides, and the checks only a person can run.
 * @param vetting The verdict the push went with.
 * @returns Both lists, empty when the push is not held.
 */
function heldFor(vetting: z.infer<typeof Vetting> | undefined): HeldFor {
  if (vetting?.verdict !== 'hold') return { upheld: [], untested: [], stopped: false };
  const listed = vetting.untested.map((entry) => entry.what);
  const open = (vetting.leftOpen ?? []).map((entry) => entry.what);
  const upheld = open.filter((what) => listed.includes(what));
  const untested = listed.filter((what) => !upheld.includes(what));
  const checks = vetting.personChecks ?? [];
  const person = checks.length === 0 ? {} : { personChecks: checks };
  return { upheld, untested, stopped: open.length > upheld.length, ...person };
}

/**
 * What happened to the edits: pushed, with why it is held for a person, why no check of Edgar's ran on it when none did, and the open point the reviser decided itself; a point the reviser could not settle, with no edit; nothing to push; failing checks, with those that fail on the base commit too and advisory ones kept apart; or another refusal, such as a protected path or a broken check environment.
 * @param state The revised state.
 * @returns The outcome.
 */
function outcomeOf(state: z.infer<typeof Revised>): RevisedOutcome {
  if (state.head !== null) {
    const link = pullLink(state.project.repository, state.pull);
    return {
      kind: 'pushed',
      link,
      held: heldFor(state.vetting),
      standing: standingOf(state.draft),
      ...(state.verify?.verdict === 'no_checks' ? { noneRan: noneRanWhy(state.project) } : {}),
      ...(state.verify?.verdict === 'unproved' ? { unproved: true } : {}),
      ...(state.asked === undefined ? {} : { assumed: state.asked }),
      ...(state.unclear === undefined ? {} : { unclear: state.unclear }),
    };
  }
  if (state.unclear !== undefined) return { kind: 'asked', unclear: state.unclear };
  if (state.asked !== undefined) return { kind: 'asked', unclear: state.asked };
  const checks = state.verify?.checks ?? [];
  const failing = checks.filter(
    (check) => check.verdict !== 'passed' && check.failsOnBase !== true && check.advisory !== true,
  );
  const { refusal } = state;
  if (refusal !== undefined && (refusal.code !== 'error_verify_failed' || failing.length === 0))
    return { kind: 'refused', reason: refusal.message };
  if (state.verify === null || pushable(state)) return { kind: 'unchanged' };
  const onBase = checks.filter((check) => check.verdict !== 'passed' && check.failsOnBase === true);
  return {
    kind: 'failed',
    checks: failing.map((check) => check.name),
    onBase: onBase.map((check) => check.name),
  };
}

/**
 * The problem a revision whose edits were held back ends with: for a review that still blocks the edits or could not read them, why, each finding still upheld on its own line and the files of the edits not pushed, which the card's ending says before the fix, what a person can do next; the refusal itself when it is not a failing check, such as a protected path, a broken check environment or a dependency version no registry has; else the failing checks.
 * @param state The revised state.
 * @param outcome What happened to the edits, held back.
 * @returns The problem.
 */
function heldBack(
  state: z.infer<typeof Revised>,
  outcome: Extract<RevisedOutcome, { readonly kind: 'failed' | 'refused' }>,
): Problem {
  const code = state.refusal?.code ?? '';
  switch (code) {
    case 'error_review_blocked':
    case 'error_review_unread': {
      const { kind, description, fix } = errors[code];
      const upheld = code === 'error_review_blocked' ? (state.open ?? []) : [];
      const stop = reviewStopText({ upheld, files: state.unpushed ?? [] });
      return { code, kind, message: `${description}\n\n${stop}`, fix };
    }
    case 'error_checks_environment':
    case 'error_check_command_missing':
    case 'error_protected_path':
    case 'error_revision_stopped':
    case 'error_dependency_unresolved': {
      const { kind, fix } = errors[code];
      return { code, kind, message: outcome.kind === 'refused' ? outcome.reason : '', fix };
    }
    default:
      return problem(errors, 'error_verify_failed', {
        checks: outcome.kind === 'failed' ? outcome.checks.join(', ') : outcome.reason,
      });
  }
}

/**
 * Owes the reply in the comment's thread, once per comment id, and once the change is pushed announces the review done, with the plan's kind of change and the verifier's risk, or the plan's when the verifier did not run; each point not done, by the reviser's refusal, a finding review still upholds, or a review loop that stopped short of clean, is named as not done in both, and what the verifier held is named too; edits held back hand their problem to the last step.
 * @param ports The ports.
 * @param context The step's context, whose transaction the reply joins.
 * @param state The revised state.
 * @returns The same state, or the halt.
 */
async function replied(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Revised>,
): Promise<Result<z.infer<typeof Revised> | z.infer<typeof Halt>, CallFailure>> {
  const extra = notDoneOf({ ...state, said: { ...state.said, refused: [] } });
  const said = {
    ...state.said,
    refused: [...state.said.refused, ...extra.map((reason) => ({ reason }))],
  };
  const outcome = outcomeOf(state);
  await replyTo(ports, context, state.input, revisedText(said, outcome));
  if (outcome.kind === 'pushed') {
    const summary = reviewDoneSummary(notDoneOf(state), outcome.held);
    const { risk, riskReason } = state.vetting ?? state.plan;
    const judged = { type: state.plan.type, risk, riskReason };
    const notice = reviewDone(state.card, noticePull(state), summary, judged);
    await ports.notify(context, notice, `review_done:${state.input.commentId}`);
  }
  if (outcome.kind === 'failed' || outcome.kind === 'refused')
    return ok({ halt: heldBack(state, outcome) });
  return ok(state);
}

/**
 * How the pull request stands after the push, for the reply.
 * @param draft Whether it is a draft, or undefined when that could not be read.
 * @returns Draft, ready or unknown.
 */
function standingOf(draft: boolean | undefined): PullStanding {
  if (draft === undefined) return 'unknown';
  return draft ? 'draft' : 'ready';
}

/**
 * The revised pull request as a notice names it, without the facts only the flow keeps, which a notice refuses.
 * @param state The revised run's state.
 * @returns The pull request for a notice.
 */
function noticePull(state: z.infer<typeof Taken>): NoticePull {
  const { number, url } = state.pull;
  return { repository: state.project.repository, number, url, title: pullTitle(state.plan) };
}

/**
 * The steps from the comment to the reviser's answer: take, checkout, revise, and the question wait.
 * @param ports The ports.
 * @returns The steps.
 */
function reviseSteps(ports: RevisePorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'taken',
      stage: 0,
      kind: 'local',
      input: ReviseInput,
      output: Taken,
      run: (context, input) => taken(ports, context, input),
    }),
    idempotent(
      'slot',
      0,
      { input: Taken, output: Ready },
      (state) => state.branch,
      (context, state, signal) => checkedOut(ports, context, state, signal),
      checksSeconds,
    ),
    agentStep('revise', 1, reviseAgents.revise, Ready, revisePrompt),
    carry(
      'revised',
      1,
      z.union([Ready, Revised]),
      (context, reply) => revised(ports, context, reply),
      ['gated', 'replied', 'revise'],
    ),
    personWait('question', 1, Ready, PersonAnswer),
    defineLocalStep({
      name: 'heard',
      stage: 1,
      kind: 'local',
      jumps: ['revise'],
      input: PersonAnswer,
      output: Ready,
      run: (context, answer) => heard(ports, context, answer),
    }),
  ];
}

/**
 * The last step: a revision that pushed or had nothing to push ends succeeded, one a person stopped before its push ends cancelled with the reason, as card.to-pr ends for a person's decline, so nobody hears of a failure, and any other halt ends it with its problem after its reply was posted.
 * @param outcome The revised state, or the halt an earlier step handed on.
 * @returns The revised state, the cancel, or the stop.
 */
function revisionEnded(
  outcome: z.infer<typeof Revised> | z.infer<typeof Halt>,
): Result<z.infer<typeof Revised> | Cancel, CallFailure> {
  if (!('halt' in outcome)) return ok(outcome);
  if (outcome.halt.code === 'error_revision_stopped') return ok(new Cancel(outcome.halt));
  return err(stop(outcome.halt));
}

/** The stage card.revise runs card.to-pr's gates in, the one its checks and push run in, so a run recorded before the gates keeps the stage of every step it recorded. */
const pushStage = 2;

/**
 * card.to-pr's gates on the revision before its push, at the push's stage: the read of the edits, verify with the base comparison, the review loop with the project's knobs and card.to-pr's decision after each round, then the verifier.
 * @param ports The ports.
 * @returns The steps.
 */
function gateSteps(ports: RevisePorts): readonly Step<unknown, unknown>[] {
  const steps: readonly Step<unknown, unknown>[] = [
    idempotent(
      'gated',
      pushStage,
      { input: Revised, output: z.union([Proved, Refused]) },
      (state) => state.slot.path,
      (context, state, signal) => gated(ports, context, state, signal),
    ),
    verifyStep(ports),
    defineLocalStep({
      name: 'gate-checked',
      stage: pushStage,
      kind: 'local',
      show: true,
      jumps: ['stage-vet', 'replied'],
      input: z.union([Reviewable, Refused]),
      output: z.union([Reviewable, Reviewed, Revised]),
      run: (context, outcome) => gateChecked(ports, context, outcome),
    }),
    ...roundSteps(ports),
    ...loopEndSteps(ports),
  ];
  return steps.map((step) => ({ ...step, stage: pushStage }));
}

/**
 * The end of the revision's review loop: card.to-pr's decision after each round, the fixer, the verifier behind card.to-pr's vet gate with its approval, and card.to-pr's clearance before the push, with its question to a person when the project's approvals ask one.
 * @param ports The ports.
 * @returns The steps.
 */
function loopEndSteps(ports: RevisePorts): readonly Step<unknown, unknown>[] {
  return [
    defineLocalStep({
      name: 'gate-decided',
      stage: pushStage,
      kind: 'local',
      show: true,
      jumps: ['fix', 'verify', 'stage-vet', 'replied'],
      input: Reviewed,
      output: z.union([Reviewed, Proved, Revised]),
      run: (context, state) => gateDecided(ports, context, state),
    }),
    agentStep('fix', pushStage, cardAgents.fix, Reviewed, fixPrompt),
    defineLocalStep({
      name: 'fixed',
      stage: pushStage,
      kind: 'local',
      show: true,
      jumps: ['verify', 'fix', 'replied'],
      input: Reply,
      output: z.union([Proved, Reviewed, Revised]),
      run: (context, reply) => gateFixed(ports, context, reply),
    }),
    ...approvalSteps(ports, 'vet', {
      stage: pushStage,
      input: Reviewed,
      output: z.union([Reviewed, Revised, Vetted]),
      jumps: ['vet', 'commit', 'replied', 'hold'],
      run: (context, state) => vetStarted(ports, context, state),
    }),
    agentStep('vet', pushStage, cardAgents.verify, Reviewed, revisionVetPrompt),
    carry(
      'vetted',
      pushStage,
      z.union([Revised, Reviewed, Vetted]),
      (context, reply) => gateVetted(ports, context, reply),
      ['vet', 'commit', 'replied', 'hold'],
    ),
    personWait('hold', pushStage, Vetted, cardAnswers.hold),
    defineLocalStep({
      name: 'released',
      stage: pushStage,
      kind: 'local',
      show: true,
      jumps: ['commit', 'replied'],
      input: cardAnswers.hold,
      output: Revised,
      run: (context, answer) => releasedRevision(ports, context, answer),
    }),
  ];
}

/**
 * The steps from the edits to the thread: the checks a run from before the gates still runs, the gates, the push with its lookup, the reply, the hand-over to the run that opened the pull request, and the end.
 * @param ports The ports.
 * @returns The steps.
 */
function pushSteps(ports: RevisePorts): readonly Step<unknown, unknown>[] {
  return [
    idempotent(
      'check',
      2,
      { input: Revised, output: Revised },
      (state) => state.slot.path,
      (_context, state, signal) => checked(ports, state, signal),
      checksSeconds,
    ),
    ...gateSteps(ports),
    defineRemoteStep({
      kind: 'remote',
      delivery: 'lookup',
      retry: defaultRetryPolicy,
      name: 'commit',
      stage: 2,
      display: 'commit',
      runSeconds: pushSeconds,
      input: Revised,
      output: Revised,
      target: (state) => state.branch,
      call: (_context, state, _key, signal) => committed(ports, state, signal),
      lookup: (context, _key, signal) => commitFound(ports, context, signal),
    }),
    defineLocalStep({
      name: 'replied',
      stage: 3,
      kind: 'local',
      show: true,
      input: Revised,
      output: z.union([Revised, Halt]),
      run: (context, state) => replied(ports, context, state),
    }),
    defineLocalStep({
      name: 'handed',
      stage: 3,
      kind: 'local',
      input: z.union([Revised, Halt]),
      output: z.union([Revised, Halt]),
      run: (context, outcome) => handed(ports, context, outcome),
    }),
    defineLocalStep({
      name: 'ended',
      stage: 3,
      kind: 'local',
      input: z.union([Revised, Halt]),
      output: Revised,
      run: async (_context, outcome) => revisionEnded(outcome),
    }),
  ];
}

/**
 * The card.revise workflow: a team member's comment on Edgar's pull request or its card, acted on in a checkout of the pull request's head, passed through card.to-pr's own gates (verify, the review loop and the verifier) and its credential scan, pushed to the pull request's branch, answered in the comment's thread, and handed to the run that opened the pull request, which waits for CI on the new head and decides afresh whether it is ready. Comment text is fenced and never instructions; an outside author never revises.
 * @param ports Every outside effect.
 * @returns The checked workflow, or the first problem with its definition.
 */
export function cardRevise(ports: RevisePorts): Result<Workflow, Problem> {
  return defineWorkflow({
    name: 'card.revise',
    steps: [...reviseSteps(ports), ...pushSteps(ports)],
    triggers: ['revise'],
  });
}
