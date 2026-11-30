import {
  ok,
  operationId,
  problem,
  type CallFailure,
  type NoticePull,
  type Problem,
  type Result,
} from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '@edgar/agents';
import { settled } from './cycle';
import {
  blockedQuestion,
  catchUpQuestion,
  catchUpStoppedText,
  ciFailingQuestion,
  ciStoppedAskedText,
  declinedNotice,
  declinedText,
  approvalQuestion,
  holdQuestion,
  pullLink,
  questionComment,
  questionNotice,
  recommended,
  refusedQuestion,
  stoppedText,
  uncheckedQuestion,
  type NoticeItem,
} from '../shared/messages';
import type { AskedQuestion, CardPorts, QuestionOption } from '../shared/ports';
import { forgeOf, touchedProtected } from './push';
import { nextRound, parkQuestion, parkRecommendation, reviewLimits } from '../verdicts/review';
import {
  ApproveOption,
  AskOption,
  Asking,
  Drafted,
  HoldOption,
  ParkOption,
  Reviewed,
  RetryOption,
  Seen,
  Slotted,
  type Reviewable,
  Vetted,
  Vetting,
  type AskAnswer,
  type Halt,
  type HoldAnswer,
  type ParkAnswer,
  type RetryAnswer,
  type Proved,
  type Refused,
  type Triaged,
  type ProjectFacts,
} from '../shared/state';
import { halted, moved } from './tracker';
import { carried, replyJson, Reply, reread } from '../shared/reply';
import { factName, parseTriage, TriageAnswer } from '../verdicts/triage';

/** How each answer a person may give reads, keyed by the value its wait parses. */
const answerLabels = {
  one_more_round: 'One more round',
  ship: 'Ship as it is',
  work: 'Work on it',
  go: 'Go on',
  stop: 'Stop',
} satisfies Record<
  z.infer<typeof ParkOption> | z.infer<typeof AskOption> | z.infer<typeof ApproveOption>,
  string
>;

/** What the fixer answers: what it changed, or why it will not fix a finding. */
const FixAnswer = z.union([
  z.strictObject({ changed: z.string() }),
  z.strictObject({ refusal: z.string().min(1).max(1000) }),
]);

/** What the verifier must answer: a hold also names the question a person must answer and the answer it recommends, so a hold without them goes back to the verifier. */
const VetReply = z.discriminatedUnion('verdict', [
  Vetting.extend({ verdict: z.literal('ship') }),
  Vetting.extend({
    verdict: z.literal('hold'),
    question: Vetting.shape.question.unwrap(),
    recommendation: HoldOption,
  }),
]);

/** The question a person wait shows: the wait, its text, its answers, and the answer Edgar recommends, which the text also says. */
interface Question {
  readonly waitStep: z.infer<typeof Slotted>['asked'][number];
  readonly prompt: string;
  readonly options: readonly QuestionOption[];
  readonly recommendation?: keyof typeof answerLabels;
}

/**
 * Says Edgar's recommended answer in a question, and keeps it beside the question, so the web app marks it.
 * @param prompt The question.
 * @param recommendation The answer Edgar recommends.
 * @returns The question that says the recommendation, and the recommendation.
 */
function advised(
  prompt: string,
  recommendation: keyof typeof answerLabels,
): Required<Pick<Question, 'prompt' | 'recommendation'>> {
  return { prompt: recommended(prompt, answerLabels[recommendation]), recommendation };
}

/**
 * Lists the answers a wait's answer schema accepts, in its order.
 * @param answers The enum values of the wait's answer.
 * @returns The options a person picks from.
 */
export function optionsOf(
  answers: readonly (keyof typeof answerLabels)[],
): readonly QuestionOption[] {
  return answers.map((answer) => ({ optionId: answer, label: answerLabels[answer] }));
}

/**
 * Asks a person before a wait: records the question the wait shows, owes it on the card it came from, on its feed's own mount, as a comment that lists its answers and says how a reply answers it, keyed on the run, the wait and the count so each question is posted once, and queues its Slack notice, all landing with the step's commit; the first question for a wait is posted, a repeat goes into its thread.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param item The card the question goes on.
 * @param question The wait it is for, its text, its options, how many questions that wait asked with this one, and the run's open pull requests the notice lists.
 * @returns Nothing.
 */
export async function raise(
  ports: Pick<CardPorts, 'ask' | 'owe' | 'notify' | 'now'>,
  context: LocalContext,
  item: NoticeItem,
  question: AskedQuestion & { readonly count: number; readonly pulls?: readonly NoticePull[] },
): Promise<void> {
  const { count, pulls, ...asked } = question;
  await ports.ask(context, asked);
  await ports.owe(
    context,
    {
      operationId: operationId(`${context.runId}:question:${asked.waitStep}`, count),
      target: item.upstreamId,
      slot: `comment:question:${context.runId}:${asked.waitStep}:${count}`,
      desired: questionComment(asked.prompt, asked.options),
      queuedAt: ports.now(),
    },
    'source',
  );
  const { notice, key } = questionNotice(item, asked.waitStep, count, asked.prompt, pulls);
  await ports.notify(context, notice, key);
}

/**
 * Keeps the instruction a person gave with an answer, so every later round's prompt carries it.
 * @param state The state the run goes on with.
 * @param text The instruction, if the person gave one.
 * @returns The state with the instruction added.
 */
export function heard<S extends z.infer<typeof Slotted>>(state: S, text: string | undefined): S {
  return text === undefined ? state : { ...state, instructions: [...state.instructions, text] };
}

/**
 * Asks a person before one of card.to-pr's waits and counts the question in the state.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param state The state the run parks with.
 * @param question The wait it is for, its text and its options.
 * @returns The state with the question counted.
 */
export async function ask<S extends z.infer<typeof Slotted>>(
  ports: CardPorts,
  context: LocalContext,
  state: S,
  question: Question,
): Promise<S> {
  const asked = [...state.asked, question.waitStep];
  const count = asked.filter((step) => step === question.waitStep).length;
  await raise(ports, context, state.input.item, { ...question, count });
  await moved(ports, context, state, 'waiting');
  return { ...state, asked };
}

/**
 * Decides after verify: a check whose program is missing tells the card and ends the run, since no code change can fix it; a verified change goes to review's stage settings, unless no check ran at all, neither the project's nor a CI's, which parks on a person before any branch, as the CI stage would refuse it after; a refusal goes back to the implementer, unless it makes no progress on the one before, or the run spent the attempts `max_attempts` allows; both park on a person.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The verified or refused state.
 * @returns A jump to review or implement, or the state the park waits with.
 */
export async function checked(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewable> | z.infer<typeof Refused>,
): Promise<
  Result<
    | z.infer<typeof Slotted>
    | Jump<
        'stage-review' | 'implement' | 'ended',
        z.infer<typeof Reviewable> | z.infer<typeof Slotted> | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  if (!('refusal' in state)) {
    if (state.verify.verdict === 'passed' || state.project.ci !== 'none')
      return ok(new Jump('stage-review', state));
    const { proof: _proof, test: _test, verify: _verify, diff: _diff, ...slotted } = state;
    const options = optionsOf(RetryOption.options);
    const advice = advised(uncheckedQuestion, 'stop');
    return ok(await ask(ports, context, slotted, { waitStep: 'blocked', options, ...advice }));
  }
  const { refusal, outputs, verify: _verify, ...slotted } = state;
  if (refusal.code === 'error_check_command_missing') {
    const { kind, fix } = errors.error_check_command_missing;
    const found: Problem = {
      code: 'error_check_command_missing',
      kind,
      message: refusal.message,
      fix,
    };
    return ok(await halted(ports, context, slotted, `I stopped: ${refusal.message} ${fix}`, found));
  }
  const last = slotted.failures.at(-1);
  const next = { ...slotted, failures: [...slotted.failures, refusal] };
  const repeated = last !== undefined && stalled(last, refusal);
  const spent = next.failures.length >= ports.limits.maxAttempts;
  if (!repeated && !spent) return ok(new Jump('implement', next));
  const recommendation = repeated ? 'stop' : 'one_more_round';
  const prompt = blockedQuestion(
    refusal.message,
    outputs,
    repeated ? undefined : next.failures.length,
    answerLabels[recommendation],
  );
  const options = optionsOf(RetryOption.options);
  return ok(
    await ask(ports, context, next, { waitStep: 'blocked', prompt, options, recommendation }),
  );
}

/**
 * Tells whether a refusal makes no progress on the one before it: the same code with the same sentence, or for work left undone, a list that did not shrink.
 * @param last The refusal before.
 * @param refusal The new refusal.
 * @returns True when the implementer got no further.
 */
function stalled(
  last: z.infer<typeof Refused>['refusal'],
  refusal: z.infer<typeof Refused>['refusal'],
): boolean {
  if (last.code !== refusal.code) return false;
  if (last.undone === undefined || refusal.undone === undefined)
    return last.message === refusal.message;
  return refusal.undone >= last.undone;
}

/**
 * Decides after a review round with nextRound: blocking findings go on to the fixer, clean jumps to the verifier's stage settings, and a stuck loop owes its question and parks on a person.
 * @param ports The ports.
 * @param context The step's context.
 * @param state The reviewed state.
 * @returns The state for the fixer, or a jump to the branch or the park.
 */
export async function decided(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Reviewed>,
): Promise<
  Result<
    z.infer<typeof Reviewed> | Jump<'stage-vet' | 'park', z.infer<typeof Reviewed>>,
    CallFailure
  >
> {
  const { growthRatio, extraFiles } = state.project.knobs;
  const limits = {
    ...reviewLimits,
    maxGrowthRatio: growthRatio,
    maxExtraFiles: extraFiles,
    passes: ports.limits.reviewPasses,
  };
  const next = nextRound(state.rounds, limits, state.plan.paths);
  if (next.continue) return ok(state);
  if (next.stop.kind === 'clean') return ok(new Jump('stage-vet', state));
  const question = parkQuestion(next.stop, state.rounds.at(-1)?.upheld ?? []).question;
  const advice = advised(question, parkRecommendation(next.stop, state.rounds));
  const options = optionsOf(ParkOption.options);
  return ok(
    new Jump('park', await ask(ports, context, state, { waitStep: 'park', options, ...advice })),
  );
}

/**
 * Reads the fixer's reply: a fixed change goes back to verify, which runs the checks again before the next review; a refusal parks on a person right away with the fixer's reason (D67).
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The fixer's reply.
 * @returns A jump to verify with the proved state, a jump to the park, the jump back to the fixer for a reply that does not match, or the failure.
 */
export async function fixed(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    Jump<'verify' | 'park' | 'fix', z.infer<typeof Proved> | z.infer<typeof Reviewed>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'fix', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said) {
    const advice = advised(refusedQuestion(said.refusal), 'stop');
    const options = optionsOf(ParkOption.options);
    const parked = await ask(ports, context, state, { waitStep: 'park', options, ...advice });
    return ok(new Jump('park', parked));
  }
  const { verify: _verify, ...proved } = state;
  return ok(new Jump('verify', proved));
}

/**
 * Follows a person's answer to a parked review loop: one more round goes back to the fixer, or to verify and a new review when the last review could not read the change; ship goes on to the branch, each with the person's instruction kept; stop tells the card and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns The state for the branch, a jump to the fixer or to the end, or the failure.
 */
export async function answered(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof ParkAnswer>,
): Promise<
  Result<
    | z.infer<typeof Reviewed>
    | Jump<
        'fix' | 'verify' | 'ended',
        z.infer<typeof Reviewed> | z.infer<typeof Proved> | z.infer<typeof Halt>
      >,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'park', Reviewed);
  if (!state.ok) return state;
  const { answer: choice, text } = answer;
  if (choice !== 'stop') await moved(ports, context, state.value, 'working');
  switch (choice) {
    case 'one_more_round': {
      if ((state.value.rounds.at(-1)?.unreviewed ?? null) === null)
        return ok(new Jump('fix', heard(state.value, text)));
      const { verify: _verify, ...proved } = heard(state.value, text);
      return ok(new Jump('verify', proved));
    }
    case 'ship':
      return ok(heard(state.value, text));
    case 'stop': {
      const found = problem(errors, 'error_flow_stopped', {
        step: 'the question after the review',
      });
      return ok(await halted(ports, context, state.value, stoppedText, found));
    }
    default:
      choice satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Follows a person's answer to a parked implementer: one more round goes back to the implementer with the person's instruction kept, stop tells the card and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns A jump to the implementer or to the end, or the failure.
 */
export async function unblocked(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof RetryAnswer>,
): Promise<
  Result<Jump<'implement' | 'ended', z.infer<typeof Slotted> | z.infer<typeof Halt>>, CallFailure>
> {
  const state = await carried(ports, context, 'blocked', Slotted);
  if (!state.ok) return state;
  if (answer.answer === 'one_more_round') {
    await moved(ports, context, state.value, 'working');
    return ok(new Jump('implement', heard(state.value, answer.text)));
  }
  const found = problem(errors, 'error_flow_stopped', {
    step: 'the question after the same problem came back',
  });
  return ok(await halted(ports, context, state.value, stoppedText, found));
}

/**
 * Reads the verifier's reply: ship goes on to the evidence and the branch with what no check proved; hold, a change to a protected path, or a project whose approvals ask a person before the branch or the pull request, owes one plain question with the answer Edgar recommends and parks on a person before any branch: a hold says the verifier's own question and recommendation, and the others recommend ship, since the verifier cleared the change.
 * shortcut: `push_branch` and `open_pr` share this one wait before the branch, so nothing reaches the forge unapproved; split them once a project needs the branch pushed before a person approves the pull request.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param reply The verifier's reply.
 * @returns The state for the hold wait, a jump to the evidence, the jump back to the verifier for a reply that does not match, or the failure.
 */
export async function vetted(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Vetted>
    | Jump<'evidence' | 'vet', z.infer<typeof Vetted> | z.infer<typeof Reviewed>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'vet', Reviewed);
  if (!stored.ok) return stored;
  const read = reread('vet', reply, VetReply, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: vetting, state } = read.value;
  return ok(await cleared(ports, context, { ...state, vetting }));
}

/**
 * Decides what a vetted change needs before the branch: it goes on to the evidence when the verifier ships it, it touches no protected path and the project asks no approval; otherwise it owes one plain question with the answer Edgar recommends and parks on a person.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param next The vetted state.
 * @returns The jump to the evidence, or the state for the hold wait.
 */
export async function cleared(
  ports: CardPorts,
  context: LocalContext,
  next: z.infer<typeof Vetted> & { readonly vetting: z.infer<typeof VetReply> },
): Promise<z.infer<typeof Vetted> | Jump<'evidence', z.infer<typeof Vetted>>> {
  const { vetting } = next;
  const touched = touchedProtected(next);
  const approval = next.project.approvals.length > 0;
  if (vetting.verdict === 'ship' && touched.length === 0 && !approval)
    return new Jump('evidence', next);
  const reason =
    touched.length === 0
      ? vetting.riskReason
      : problem(errors, 'error_protected_path', { paths: touched.join(', ') }).message;
  const advice =
    vetting.verdict === 'hold'
      ? advised(holdQuestion(reason, vetting.question), vetting.recommendation)
      : advised(touched.length === 0 ? approvalQuestion : holdQuestion(reason), 'ship');
  const options = optionsOf(HoldOption.options);
  return ask(ports, context, next, { waitStep: 'hold', options, ...advice });
}

/**
 * Follows a person's answer to a held change: ship goes on to the evidence and the branch, stop tells the card and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns The state for the branch, the jump to the end, or the failure.
 */
export async function released(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof HoldAnswer>,
): Promise<Result<z.infer<typeof Vetted> | Jump<'ended', z.infer<typeof Halt>>, CallFailure>> {
  const state = await carried(ports, context, 'hold', Vetted);
  if (!state.ok) return state;
  if (answer.answer === 'ship') {
    await moved(ports, context, state.value, 'working');
    return ok(heard(state.value, answer.text));
  }
  const found = problem(errors, 'error_flow_stopped', {
    step: 'the question about the unproven change',
  });
  return ok(await halted(ports, context, state.value, stoppedText, found));
}

/** A triage reply, with each commit a decline cites that Edgar could not confirm on the project's default branch; a reply stored before the check read as none. */
export const Confirmed = Reply.extend({
  unconfirmed: z.array(z.string().min(1).max(300)).max(20).default([]),
});

/**
 * Checks the facts a "nothing" decline rests on before the run ends on it: each commit it cites must be in the project's repository and on its default branch, read through the forge, and any other fact it cites cannot be checked here, so it is listed. A decline that cites no fact, and every other decision, passes as it is. A temporary forge failure is returned, so the step is tried again; anything else that cannot be confirmed is listed.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply Triage's reply.
 * @param signal Stops the forge calls.
 * @returns The reply with the commits that could not be confirmed, or a temporary failure.
 */
export async function confirmed(
  ports: CardPorts,
  context: StepContext,
  reply: Reply,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Confirmed>, CallFailure>> {
  const json = replyJson(reply.text);
  const verdict = parseTriage(json.ok ? json.value : undefined);
  if (verdict.decision !== 'nothing') return ok({ text: reply.text, unconfirmed: [] });
  const commits = verdict.facts.flatMap((fact) => (fact.kind === 'commit' ? [fact] : []));
  const unconfirmed = verdict.facts.flatMap((fact) =>
    fact.kind === 'commit' ? [] : [`${factName(fact)} cannot be checked at triage`],
  );
  if (commits.length === 0) return ok({ text: reply.text, unconfirmed });
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const { project } = stored.value;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const head = await forge.value.head(project.repository, project.defaultBranch, signal);
  if (!head.ok && head.error.retry === 'temporary') return head;
  const tip = head.ok ? head.value : undefined;
  for (const fact of commits) {
    const short = fact.sha.slice(0, 12);
    const compare = forge.value.contains;
    if (fact.repository.toLowerCase() !== project.repository.toLowerCase()) {
      unconfirmed.push(`${short} is in ${fact.repository}, not in ${project.repository}`);
      continue;
    }
    if (tip === undefined || compare === undefined) {
      unconfirmed.push(`${short} could not be compared with ${project.defaultBranch}`);
      continue;
    }
    const held = await compare(project.repository, fact.sha, tip, signal);
    if (!held.ok && held.error.retry === 'temporary') return held;
    if (!held.ok) unconfirmed.push(`${short} could not be found in ${project.repository}`);
    else if (!held.value) unconfirmed.push(`${short} is not on ${project.defaultBranch}`);
  }
  return ok({ text: reply.text, unconfirmed });
}

/**
 * Names the step after triage decides to work: the analyst when the project turns analysis on, else the planner.
 * @param project The run's project.
 * @returns The step.
 */
export function afterTriage(project: ProjectFacts): 'analyze' | 'plan' {
  return project.analyze ? 'analyze' : 'plan';
}

/**
 * Reads triage's answer: "work" goes on to the plan, and "nothing" tells the card why and ends the run, unless a commit it cites could not be confirmed on the default branch, when the card is worked instead; "person" also tells a person where questions go. No person is asked first, since an assigned card means go. A reply that cannot be read goes back to triage once, and a second one counts as "person".
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment or question joins.
 * @param reply Triage's reply.
 * @returns The jump to the plan, the jump back to triage, or the jump that ends the run.
 */
export async function triaged(
  ports: CardPorts,
  context: LocalContext,
  reply: z.infer<typeof Confirmed>,
): Promise<
  Result<
    Jump<
      'analyze' | 'plan' | 'ended' | 'triage',
      z.infer<typeof Triaged> | z.infer<typeof Halt> | z.infer<typeof Seen>
    >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const read = reread('triage', reply, TriageAnswer, stored.value);
  if (read.ok && read.value instanceof Jump) return ok(read.value);
  const { reask: _reask, ...seen } = stored.value;
  const json = replyJson(reply.text);
  const { decision, reason, facts } = parseTriage(json.ok ? json.value : undefined);
  const refuted = decision === 'nothing' && reply.unconfirmed.length > 0;
  const acted = refuted ? 'work' : decision;
  switch (acted) {
    case 'work': {
      await moved(ports, context, seen, 'working');
      const why = refuted
        ? `${reason}\n\nTriage declined the card as already done, but Edgar could not confirm it: ${reply.unconfirmed.join('; ')}. So the card is worked.`
        : reason;
      return ok(new Jump(afterTriage(seen.project), { ...seen, reason: why, replan: null, facts }));
    }
    case 'nothing':
    case 'person': {
      const found = problem(errors, 'error_flow_declined', { step: 'triage', reason });
      const text = declinedText('triage', reason);
      if (decision === 'person')
        await ports.notify(context, declinedNotice(seen.input, reason), 'declined');
      return ok(await halted(ports, context, seen, text, found));
    }
    default:
      acted satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Follows a person's answer to triage's question: work goes on to the plan with the question and the person's instruction in triage's reason; stop tells the card and ends the run.
 * shortcut: triage no longer asks, so only a run parked on this question before it stopped asking reaches it; delete it with the `ask` wait when card.to-pr's stages are renumbered (plan W3.2), since that changes the fingerprint anyway.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns The state for the plan, the jump to the end, or the failure.
 */
export async function asked(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof AskAnswer>,
): Promise<
  Result<
    Jump<'analyze' | 'plan' | 'ended', z.infer<typeof Triaged> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'ask', Asking);
  if (!state.ok) return state;
  const { question, ...seen } = state.value;
  if (answer.answer === 'work') {
    await moved(ports, context, seen, 'working');
    const reason =
      answer.text === undefined ? question : `${question}\n\nA person answered: ${answer.text}`;
    return ok(new Jump(afterTriage(seen.project), { ...seen, reason, replan: null }));
  }
  const found = problem(errors, 'error_flow_stopped', { step: 'the question from triage' });
  return ok(await halted(ports, context, seen, stoppedText, found));
}

/**
 * Sends a CI stage on after its cycles: undecided goes back to its last cycle, so a check gets every rerun `max_repairs` allows; a real failure goes on to the fixer, up to `max_repairs` fixes, then owes one question and parks on a person; a decided stage goes on to ready.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The drafted state after a cycle.
 * @returns The state for the fixer, or a jump to the last cycle, to ready or to the park.
 */
export async function recycled(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Drafted>,
): Promise<
  Result<
    z.infer<typeof Drafted> | Jump<'ci-3' | 'ready' | 'ci-park', z.infer<typeof Drafted>>,
    CallFailure
  >
> {
  const { failing } = state.ci;
  if (failing === null) return ok(new Jump(settled(state.ci) ? 'ready' : 'ci-3', state));
  if (state.repairs < ports.limits.maxRepairs) return ok(state);
  const prompt = ciFailingQuestion(failing.check, state.repairs);
  const options = optionsOf(RetryOption.options);
  return ok(
    new Jump('ci-park', await ask(ports, context, state, { waitStep: 'ci-park', prompt, options })),
  );
}

/**
 * Reads the CI fixer's reply: a fix goes on to the checks and the push, counted against `max_repairs`; a refusal parks on a person right away with the fixer's reason.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param reply The fixer's reply.
 * @returns The state for the checks, a jump to the park, the jump back to the fixer for a reply that does not match, or the failure.
 */
export async function repaired(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<z.infer<typeof Drafted> | Jump<'ci-fix' | 'ci-park', z.infer<typeof Drafted>>, CallFailure>
> {
  const stored = await carried(ports, context, 'ci-fix', Drafted);
  if (!stored.ok) return stored;
  const read = reread('ci-fix', reply, FixAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said) {
    const check = state.ci.failing?.check ?? 'CI';
    const prompt = ciFailingQuestion(check, state.repairs, said.refusal);
    const options = optionsOf(RetryOption.options);
    const parked = await ask(ports, context, state, { waitStep: 'ci-park', prompt, options });
    return ok(new Jump('ci-park', parked));
  }
  return ok({ ...state, repairs: state.repairs + 1, ci: { ...state.ci, failing: null } });
}

/**
 * Follows a person's answer to a parked CI repair: one more round goes back to the fixer with the person's instruction kept; stop tells the card the pull request stays a draft and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns A jump to the fixer or to the end, or the failure.
 */
export async function unparked(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof RetryAnswer>,
): Promise<
  Result<Jump<'ci-fix' | 'ended', z.infer<typeof Drafted> | z.infer<typeof Halt>>, CallFailure>
> {
  const state = await carried(ports, context, 'ci-park', Drafted);
  if (!state.ok) return state;
  if (answer.answer === 'one_more_round') {
    await moved(ports, context, state.value, 'working');
    return ok(new Jump('ci-fix', heard(state.value, answer.text)));
  }
  const found = problem(errors, 'error_flow_stopped', { step: 'the question about failing CI' });
  const link = pullLink(state.value.project.repository, state.value.pull);
  return ok(await halted(ports, context, state.value, ciStoppedAskedText(link), found));
}

/** What the merger answers: how it resolved the conflicts, or why a person must. */
const MergeAnswer = z.union([
  z.strictObject({ resolved: z.string().min(1).max(2000) }),
  z.strictObject({ refusal: z.string().min(1).max(1000) }),
]);

/** How many catch-ups of a run may fail before each next failure parks on a person. */
const catchUpTries = 2;

/**
 * Counts a failed catch-up: the first goes back to merge the base once more from the pull request's head; the second, and each one after it, owes one question and parks on a person, never closing the pull request.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The drafted state of the failed catch-up.
 * @param reason Why it failed.
 * @returns The jump back to the merge, or to the park.
 */
async function stuck(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Drafted>,
  reason: string,
): Promise<Jump<'catch-up-merge' | 'catch-up-park', z.infer<typeof Drafted>>> {
  const failures = state.catchUp.failures + 1;
  const catchUp = { ...state.catchUp, failures, merging: null, conflicts: [], failure: null };
  const next = { ...state, ci: { ...state.ci, failing: null }, catchUp };
  if (failures < catchUpTries) return new Jump('catch-up-merge', next);
  const link = pullLink(state.project.repository, state.pull);
  const prompt = catchUpQuestion(link, state.project.defaultBranch, reason);
  const options = optionsOf(RetryOption.options);
  const parked = await ask(ports, context, next, { waitStep: 'catch-up-park', prompt, options });
  return new Jump('catch-up-park', parked);
}

/**
 * Sends a pushed CI fix back to the first cycle, which reads the new head's checks; during a catch-up, a pushed merge commit does the same and ends the catch-up, and a merge whose checks failed, whose conflict markers remain or whose push the forge refused is a failed catch-up.
 * @param ports The ports.
 * @param context The step's context, whose transaction a question joins.
 * @param state The drafted state after the push.
 * @returns The jump to the first cycle, back to the merge, or to the park.
 */
export async function again(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Drafted>,
): Promise<
  Result<Jump<'ci-1' | 'catch-up-merge' | 'catch-up-park', z.infer<typeof Drafted>>, CallFailure>
> {
  const { catchUp, ci } = state;
  if (catchUp.merging === null) return ok(new Jump('ci-1', state));
  const checks =
    ci.failing === null ? null : `The checks failed after the merge: ${ci.failing.check}.`;
  const failure = catchUp.failure ?? checks;
  if (failure !== null) return ok(await stuck(ports, context, state, failure));
  return ok(new Jump('ci-1', { ...state, catchUp: { ...catchUp, merging: null, conflicts: [] } }));
}

/**
 * Reads the merge of the base into the pull request: a clean one needs no agent and goes on to the checks and the push; one with conflicts goes on to the merger.
 * @param state The drafted state after the merge.
 * @returns The state for the merger, or the jump to the checks.
 */
export function conflicted(
  state: z.infer<typeof Drafted>,
): Result<z.infer<typeof Drafted> | Jump<'ci-verify', z.infer<typeof Drafted>>, CallFailure> {
  return ok(state.catchUp.conflicts.length === 0 ? new Jump('ci-verify', state) : state);
}

/**
 * Reads the merger's reply: resolved conflicts go on to the checks and the push as a merge commit; a refusal is a failed catch-up.
 * @param ports The ports.
 * @param context The step's context, whose transaction a question joins.
 * @param reply The merger's reply.
 * @returns The jump to the checks, back to the merge or to the park, the jump back to the merger for a reply that does not match, or the failure.
 */
export async function resolved(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    Jump<'ci-verify' | 'catch-up' | 'catch-up-merge' | 'catch-up-park', z.infer<typeof Drafted>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'catch-up', Drafted);
  if (!stored.ok) return stored;
  const read = reread('catch-up', reply, MergeAnswer, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: said, state } = read.value;
  if ('refusal' in said) return ok(await stuck(ports, context, state, said.refusal));
  return ok(new Jump('ci-verify', state));
}

/**
 * Follows a person's answer to a parked catch-up: one more round merges the base again with the person's instruction kept; stop tells the card the pull request stays open and ends the run.
 * @param ports The ports.
 * @param context The step's context.
 * @param answer The person's answer.
 * @returns A jump back to the merge or to the end, or the failure.
 */
export async function unstuck(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof RetryAnswer>,
): Promise<
  Result<
    Jump<'catch-up-merge' | 'ended', z.infer<typeof Drafted> | z.infer<typeof Halt>>,
    CallFailure
  >
> {
  const state = await carried(ports, context, 'catch-up-park', Drafted);
  if (!state.ok) return state;
  if (answer.answer === 'one_more_round')
    return ok(new Jump('catch-up-merge', heard(state.value, answer.text)));
  const found = problem(errors, 'error_catch_up_stopped', { number: state.value.pull.number });
  const link = pullLink(state.value.project.repository, state.value.pull);
  return ok(await halted(ports, context, state.value, catchUpStoppedText(link), found));
}
