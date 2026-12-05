import {
  err,
  fence,
  ok,
  problem,
  runId,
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
  prose,
  pullLink,
  reviewDone,
  reviewDoneSummary,
  revisedText,
  type RevisedOutcome,
} from '../shared/messages';
import { Plan } from '../card/plan';
import { card, fixPrompt, vetPrompt, voice } from '../shared/prompts';
import { emptyChange, forgeOf, pushed, pushFound } from '../card/push';
import {
  checkVerdict,
  commitId,
  Finding,
  Halt,
  ProjectFacts,
  Proved,
  reask,
  Refused,
  Reviewable,
  Reviewed,
  RunInput,
  Slotted,
  slotFacts,
  stop,
  Vetting,
} from '../shared/state';
import { busyWait } from '../card/checks';
import { teamOnly } from '../card/guards';
import { carried, Reply, reread } from '../shared/reply';
import { fencedComment, replyTo, ThreadInput, type ThreadPorts } from './thread';
import { runChecks } from '../verdicts/verify';
import { agentStep, carry, checksSeconds, idempotent, personWait } from '../shared/define';
import { cardAgents } from '../card/catalog';
import { FixAnswer, withChanged } from '../card/loop';
import { VetReply } from '../card/vetting';
import { unjudged } from '../card/revet';
import { roundSteps, verifyStep } from '../card/workflow';

/** How many times one revision answers its reviser's own question before it replies with what it did; nobody is asked. */
const ownAnswerLimit = 2;

/** Edgar's answer to its reviser's question, so the reviser decides instead of asking the person. */
const decideYourself =
  'Nobody is asked: decide this yourself. Take the reading that best fits the comment, the code and the card, make that change, and say in your reply what you assumed.';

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
});

/** After the comment was taken: the revised run's card, plan, branch and pull request, and the project now. */
const Taken = z.strictObject({
  input: ReviseInput,
  card: RunInput,
  project: ProjectFacts,
  plan: Plan,
  branch: z.string().min(1),
  pull: Parent.shape.pull,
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

/** What the reviser replies: what it changed, answered, refused and noticed, and one question or null. */
const ReviserReply = z.strictObject({
  done: z.array(z.strictObject({ comment: commentRef, change: prose(1000) })).max(50),
  answered: z.array(z.strictObject({ comment: commentRef, answer: prose(1000) })).max(50),
  refused: z.array(z.strictObject({ comment: commentRef, reason: prose(1000) })).max(50),
  noticed: z.array(z.strictObject({ what: prose(300), where: prose(300) })).max(50),
  question: prose(240).nullable(),
});

/** After the reviser answered without a question; the checks, the gates and the push fill in as they run, with the verifier's verdict on the revision and the findings review still upholds, which a state from before the gates lacks. */
const Revised = Ready.extend({
  said: ReviserReply.omit({ question: true }),
  verify: z
    .strictObject({
      verdict: z.enum(['passed', 'failed', 'pending', 'unavailable', 'no_checks']),
      checks: z.array(z.strictObject({ name: z.string(), verdict: checkVerdict })),
    })
    .nullable(),
  head: commitId.nullable(),
  vetting: Vetting.exactOptional(),
  open: z.array(Finding).exactOptional(),
});

/** What card.to-pr's gates read from the revised run; other keys are ignored. */
const GateParent = z.object(Slotted.shape);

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
  if (!parent.success)
    return err(stop(problem(errors, 'error_flow_state_invalid', { step: 'parent' })));
  const project = await ports.project(context);
  if (!project.ok) return project;
  const { plan, branch, pull } = parent.data;
  return ok({ input, card: parent.data.input, project: project.value, plan, branch, pull });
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
 * The revise prompt: the pull request, its plan, the failing check's log when the comment is about one, the reviser's earlier questions with their answers, the fenced comment and the card.
 * @param state The ready state.
 * @returns The prompt.
 */
function revisePrompt(state: z.infer<typeof Ready>): string {
  const { failing, talk } = state;
  const asked = talk.map((entry) => `Q: ${entry.question}\nA: ${entry.answer}`).join('\n\n');
  return [
    'A team member commented on your pull request. Do what the comment asks in the checkout, each point as written and no wider. Edit files only: do not commit or push.',
    `Pull request: ${state.pull.url}\nPlan it was made from: ${state.plan.summary}`,
    ...(failing === null
      ? []
      : [
          `The comment is about the failing check ${failing.check}.`,
          failing.tail === null
            ? 'Its log could not be read.'
            : fence(untrusted(failing.tail), `the end of the ${failing.check} log`),
        ]),
    ...(talk.length === 0
      ? []
      : ['Your earlier questions and the answers:', fence(untrusted(asked), 'the answers')]),
    voice,
    'Reply with one JSON object: {"done": [{"comment": string, "change": string}], "answered": [{"comment": string, "answer": string}], "refused": [{"comment": string, "reason": string}], "noticed": [{"what": string, "where": string}], "question": null | string}. "comment" is the comment id below. Ask a question only when two readings of the comment would ship different code.',
    'Put every point the comment asks for in exactly one list: done, answered or refused, with the reason for each point you did not do.',
    `The comment's id: ${state.input.commentId}`,
    fencedComment(state.input),
    card({ input: state.card }),
  ].join('\n\n');
}

/**
 * Reads the reviser's reply: a question is answered by Edgar, who tells it to decide; edits go on to card.to-pr's gates, and a reply with none goes straight to the thread.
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
  const { question, ...said } = parsed;
  const next = { ...state, said, verify: null, head: null };
  if (question !== null) {
    if (state.talk.length >= ownAnswerLimit) return ok(new Jump('replied', next));
    const talk = [...state.talk, { question, answer: decideYourself }];
    return ok(new Jump('revise', { ...state, talk, pending: null }));
  }
  return ok(new Jump(said.done.length === 0 ? 'replied' : 'gated', next));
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
 * Whether the checks let the edits be pushed: all passed, or the project lists none.
 * @param state The revised state.
 * @returns True when the push may go ahead.
 */
function passed(state: z.infer<typeof Revised>): boolean {
  return state.verify?.verdict === 'passed' || state.verify?.verdict === 'no_checks';
}

/**
 * Pushes the edits to the pull request's branch with card.to-pr's commit, after the same credential scan; edits the checks refused are not pushed, and edits that leave no change push nothing, so the reply says no change was made.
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
  if (!passed(state)) return ok(state);
  const head = await pushed(ports, state, 'Apply the changes asked for in review', signal);
  if (head.ok) return ok({ ...state, head: head.value.head });
  return emptyChange(head.error) ? ok(state) : head;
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
  return head.value === 'absent' ? ok('absent') : ok({ ...state.value, head: head.value.head });
}

/**
 * Gives the reviser's edits to card.to-pr's gates as the run that opened the pull request sees its change: its plan, card, approvals and instructions, with the comment as the newest instruction, in the revision's checkout, read against the pull request's head, with no review round yet and no test of its own.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The revised state.
 * @returns The state verify starts from, or the stop for a revised run whose state cannot be read.
 */
async function gated(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Revised>,
): Promise<Result<z.infer<typeof Proved>, CallFailure>> {
  const raw = await ports.parent(context, state.input.runId);
  if (!raw.ok) return raw;
  const parent = GateParent.safeParse(raw.value);
  if (!parent.success)
    return err(stop(problem(errors, 'error_flow_state_invalid', { step: 'parent' })));
  const { extraRound: _extraRound, basePassed: _basePassed, ...kept } = parent.data;
  return ok({
    ...kept,
    project: state.project,
    slot: state.slot,
    failures: [],
    rounds: [],
    instructions: [...kept.instructions, state.input.body],
    test: null,
    proof: 'not_a_bug',
  });
}

/**
 * Reads verify's outcome: passed goes on to review; edits that leave no change, or checks that refused them, go to the thread with nothing pushed.
 * @param ports The ports.
 * @param context The step's context.
 * @param outcome Verify's outcome.
 * @returns The state for review, the jump to the reply, or the failure.
 */
async function gateChecked(
  ports: RevisePorts,
  context: LocalContext,
  outcome: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<
  Result<z.infer<typeof Reviewable> | Jump<'replied', z.infer<typeof Revised>>, CallFailure>
> {
  if (!('refusal' in outcome)) return ok(outcome);
  const state = await carried(ports, context, 'gated', Revised);
  if (!state.ok) return state;
  const { refusal } = outcome;
  if (refusal.code === 'error_change_empty') return ok(new Jump('replied', state.value));
  const ran = (outcome.verify?.checks ?? []).map(({ name, verdict }) => ({ name, verdict }));
  const checks = ran.length > 0 ? ran : [{ name: refusal.code, verdict: 'failed' as const }];
  return ok(new Jump('replied', { ...state.value, verify: { verdict: 'failed', checks } }));
}

/**
 * Decides after a review round of the revision: upheld findings go to the fixer while the project's review passes last, and the loop's end goes to the verifier.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The jump to the fixer, the verifier or the push, or the failure.
 */
async function gateDecided(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): ReturnType<typeof loopEnded> {
  const upheld = state.rounds.at(-1)?.upheld ?? [];
  if (upheld.length > 0 && state.rounds.length < ports.limits.reviewPasses)
    return ok(new Jump('fix', state));
  return loopEnded(ports, context, state);
}

/**
 * Ends the revision's review loop: the verifier judges the revision, or, with the vet stage turned off, the push goes ahead with the plan's risk, as card.to-pr's does.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The jump to the verifier or the push, or the failure.
 */
async function loopEnded(
  ports: RevisePorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<
  Result<
    Jump<'fix' | 'vet', z.infer<typeof Reviewed>> | Jump<'commit', z.infer<typeof Revised>>,
    CallFailure
  >
> {
  if (state.project.stages['vet']?.enabled !== false) return ok(new Jump('vet', state));
  const { risk, riskReason } = state.plan;
  const next = await judgedRevision(ports, context, state, {
    untested: [],
    risk,
    riskReason,
    verdict: 'ship',
  });
  return next.ok ? ok(new Jump('commit', next.value)) : next;
}

/**
 * Reads the fixer's answer: fixes go back to verify and the next review round; a refusal ends the loop with its findings still open.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The fixer's reply.
 * @returns The jump to verify, the fixer again, the verifier or the push, or the failure.
 */
async function gateFixed(
  ports: RevisePorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | Jump<'verify', z.infer<typeof Proved>>
    | Jump<'fix' | 'vet', z.infer<typeof Reviewed>>
    | Jump<'commit', z.infer<typeof Revised>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'fix', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said) return loopEnded(ports, context, state);
  const { verify: _verify, rounds, ...proved } = state;
  return ok(new Jump('verify', { ...proved, rounds: withChanged(rounds, said) }));
}

/**
 * Reads the verifier's verdict on the revision into the state the push and the reply read.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The verifier's reply.
 * @returns The state for the push, the jump back to the verifier for a reply that does not match, or the failure.
 */
async function gateVetted(
  ports: RevisePorts,
  context: LocalContext,
  reply: Reply,
): Promise<Result<z.infer<typeof Revised> | Jump<'vet', z.infer<typeof Reviewed>>, CallFailure>> {
  const stored = await carried(ports, context, 'vet', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('vet', reply, VetReply, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  return judgedRevision(ports, context, read.value.state, read.value.value);
}

/**
 * The revised state after the gates: what verify ran, the verdict and the findings review still upholds.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @param vetting The verdict.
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
  const checks = state.verify.checks.map(({ name, verdict }) => ({ name, verdict }));
  const open = state.rounds.at(-1)?.upheld ?? [];
  return ok({ ...stored.value, verify: { verdict: state.verify.verdict, checks }, vetting, open });
}

/**
 * Hands a push to the run that opened the pull request, with the verifier's verdict, so that run waits for CI on the pushed head and decides afresh; nothing pushed hands nothing over.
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
  if ('halt' in outcome || outcome.head === null) return ok(outcome);
  const parent = runId.safeParse(outcome.input.runId);
  if (!parent.success) return ok(outcome);
  const { number, url } = outcome.pull;
  const vetting = outcome.vetting ?? unjudged;
  await ports.handOver(context, parent.data, {
    number,
    state: 'pushed',
    url,
    head: outcome.head,
    vetting,
  });
  return ok(outcome);
}

/**
 * Owes the reply in the comment's thread, once per comment id, and once the change is pushed announces the review done to the requests channel; each point not done, by the reviser's refusal or a finding review still upholds, is named as not done in both; edits the checks refused hand their problem to the last step.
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
  const failing = (state.verify?.checks ?? []).filter((check) => check.verdict !== 'passed');
  const open = (state.open ?? []).map((finding) => ({
    reason: `${finding.summary.replace(/[.!?]+$/, '')} in ${finding.path}, which my review still upholds`,
  }));
  const said = { ...state.said, refused: [...state.said.refused, ...open] };
  const outcome: RevisedOutcome =
    state.head !== null
      ? { kind: 'pushed', link: pullLink(state.project.repository, state.pull) }
      : state.verify === null || passed(state)
        ? { kind: 'unchanged' }
        : { kind: 'failed', checks: failing.map((check) => check.name) };
  await replyTo(ports, context, state.input, revisedText(said, outcome));
  if (outcome.kind === 'pushed') {
    const summary = reviewDoneSummary(said.refused.map((entry) => entry.reason));
    const notice = reviewDone(state.card, noticePull(state), summary);
    await ports.notify(context, notice, `review_done:${state.input.commentId}`);
  }
  if (outcome.kind !== 'failed') return ok(state);
  const checks = failing.map((check) => `${check.name} (${check.verdict})`).join(', ');
  return ok({ halt: problem(errors, 'error_verify_failed', { checks }) });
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

/** The stage card.revise runs card.to-pr's gates in, the one its checks and push run in, so a run recorded before the gates keeps the stage of every step it recorded. */
const pushStage = 2;

/**
 * card.to-pr's gates on the revision before its push, at the push's stage: verify with the base comparison, the review loop with the project's knobs, then the loop's end.
 * @param ports The ports.
 * @returns The steps.
 */
function gateSteps(ports: RevisePorts): readonly Step<unknown, unknown>[] {
  const steps: readonly Step<unknown, unknown>[] = [
    defineLocalStep({
      name: 'gated',
      stage: pushStage,
      kind: 'local',
      input: Revised,
      output: Proved,
      run: (context, state) => gated(ports, context, state),
    }),
    verifyStep(ports),
    defineLocalStep({
      name: 'gate-checked',
      stage: pushStage,
      kind: 'local',
      show: true,
      jumps: ['replied'],
      input: z.union([Reviewable, Refused]),
      output: z.union([Reviewable, Revised]),
      run: (context, outcome) => gateChecked(ports, context, outcome),
    }),
    ...roundSteps(ports),
    ...loopEndSteps(ports),
  ];
  return steps.map((step) => ({ ...step, stage: pushStage }));
}

/**
 * The end of the revision's review loop: the decision after each round, the fixer, and the verifier with the vet stage's settings.
 * @param ports The ports.
 * @returns The steps.
 */
function loopEndSteps(ports: RevisePorts): readonly Step<unknown, unknown>[] {
  const ended = ['fix', 'vet', 'commit'];
  return [
    defineLocalStep({
      name: 'gate-decided',
      stage: pushStage,
      kind: 'local',
      show: true,
      jumps: ended,
      input: Reviewed,
      output: z.union([Reviewed, Revised]),
      run: (context, state) => gateDecided(ports, context, state),
    }),
    agentStep('fix', pushStage, cardAgents.fix, Reviewed, fixPrompt),
    defineLocalStep({
      name: 'fixed',
      stage: pushStage,
      kind: 'local',
      show: true,
      jumps: ['verify', ...ended],
      input: Reply,
      output: z.union([Proved, Reviewed, Revised]),
      run: (context, reply) => gateFixed(ports, context, reply),
    }),
    agentStep('vet', pushStage, cardAgents.verify, Reviewed, vetPrompt),
    carry(
      'vetted',
      pushStage,
      z.union([Revised, Reviewed]),
      (context, reply) => gateVetted(ports, context, reply),
      ['vet'],
    ),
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
      run: async (_context, outcome) => ('halt' in outcome ? err(stop(outcome.halt)) : ok(outcome)),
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
