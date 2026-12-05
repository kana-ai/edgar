import { ok, operationId, problem, type CallFailure, type Result } from '@edgar/core';
import { Jump, type LocalContext, type StepContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import {
  declinedNotice,
  declinedText,
  pullLink,
  reviewAskedText,
  sentence,
  stoppedText,
} from '../shared/messages';
import type { CardPorts } from '../shared/ports';
import { closeOffered, closed } from './close';
import { handedOver } from './move';
import { forgeOf } from './push';
import {
  Asking,
  reaskReplyLimit,
  Seen,
  type AskAnswer,
  type Halt,
  type Handed,
  type Moved,
  type Triaged,
  type ProjectFacts,
} from '../shared/state';
import { comment, halted, moved } from './tracker';
import { carried, replyJson, Reply, reread } from '../shared/reply';
import {
  factName,
  parseTriage,
  TriageAnswer,
  waitable,
  type TriageVerdict,
} from '../verdicts/triage';

/** A triage reply, with each commit a decline cites that Edgar could not confirm on the project's default branch, a reply stored before the check read as none, for a review, the link of the pull request Edgar asked to review with its address, which a reply stored before it lacks, or why it could not ask, and, for a move, why its proof did not hold, absent when it held, could not be checked or was never checked. */
export const Confirmed = Reply.extend({
  unconfirmed: z.array(z.string().min(1).max(300)).max(20).default([]),
  disproved: z.string().min(1).max(300).optional(),
  review: z
    .union([
      z.strictObject({
        link: z.string().min(1).max(600),
        url: z.string().min(1).max(600).exactOptional(),
      }),
      z.strictObject({ refused: z.string().min(1).max(300) }),
    ])
    .optional(),
});

/**
 * Whether a repository is the project's own or one of the workspace's other projects' repositories.
 * @param project The run's project.
 * @param repository The repository.
 * @returns Whether the workspace holds it.
 */
function inWorkspace(project: ProjectFacts, repository: string): boolean {
  const held = [project.repository, ...project.neighbours.map((entry) => entry.repository)];
  return held.some((entry) => entry.toLowerCase() === repository.toLowerCase());
}

/**
 * Asks the forge to review the pull request a "review" decision names, once it is in a repository of the workspace and still open; anything that stops the request is kept as the reason a person takes over, and a temporary forge failure is returned, so the step is tried again.
 * shortcut: another project's repository is asked through the run project's forge mount, since the project facts carry no mount for it; add the mount to the neighbours when a workspace mixes forges.
 * @param ports The ports.
 * @param context The step's context.
 * @param text Triage's reply.
 * @param pull The pull request the decision names.
 * @param signal Stops the forge calls.
 * @returns The reply with the pull request's link or why it could not be asked, or a temporary failure.
 */
async function requested(
  ports: CardPorts,
  context: StepContext,
  text: string,
  pull: NonNullable<TriageVerdict['pull']>,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Confirmed>, CallFailure>> {
  const refused = (why: string) => ok({ text, unconfirmed: [], review: { refused: why } });
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const { project } = stored.value;
  if (!inWorkspace(project, pull.repository))
    return refused('the pull request is not in a repository of this workspace');
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const request = forge.value.requestReview;
  if (request === undefined) return refused("this project's forge cannot be asked for a review");
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value) return refused('a replay asks nobody for a review');
  const read = await forge.value.pull(pull.repository, pull.number, signal);
  if (!read.ok && read.error.retry === 'temporary') return read;
  if (!read.ok) return refused('the pull request could not be read');
  if (read.value.state !== 'open') return refused('the pull request is no longer open');
  const operation = operationId(`${context.runId}:review-request`, 0);
  const asked = await request(pull.repository, pull.number, operation, signal);
  if (!asked.ok && asked.error.retry === 'temporary') return asked;
  if (!asked.ok) return refused('the forge refused the request for a review');
  const link = pullLink(pull.repository, read.value);
  return ok({ text, unconfirmed: [], review: { link, url: read.value.url } });
}

/**
 * Checks the file a move names as its proof: it must be in the repository of the project the card moves to and, by the forge's word, on that repository's default branch. A move to a project the card cannot go to is left to the move itself, and a check the forge cannot make, or that fails, lets the move go, so an outage never holds a card.
 * shortcut: the target's repository is read through the run project's forge mount, since the project facts carry no mount for it; add the mount to the neighbours when a workspace mixes forges.
 * @param ports The ports.
 * @param context The step's context.
 * @param verdict Triage's move.
 * @param signal Stops the forge call.
 * @returns Why the proof did not hold, undefined when it held or could not be checked, or the failure to read the stored state.
 */
async function disproof(
  ports: CardPorts,
  context: StepContext,
  verdict: TriageVerdict,
  signal: AbortSignal,
): Promise<Result<string | undefined, CallFailure>> {
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const { project, movable } = stored.value;
  const target = verdict.project;
  if (target === undefined || !movable.includes(target)) return ok(undefined);
  const { proof } = verdict;
  if (proof === undefined)
    return ok(
      `The move names no proof. Add "proof": {"repository", "path"} with a file in ${target}'s repository that holds what the card names.`,
    );
  const repository = project.neighbours.find((entry) => entry.project === target)?.repository;
  if (repository === undefined) return ok(undefined);
  if (proof.repository.toLowerCase() !== repository.toLowerCase())
    return ok(`The proof names ${proof.repository}, but ${target} works on ${repository}.`);
  const forge = forgeOf(ports, project.mount);
  const check = forge.ok ? forge.value.hasPath : undefined;
  if (check === undefined) return ok(undefined);
  const found = await check(repository, proof.path, signal);
  if (!found.ok || found.value) return ok(undefined);
  return ok(`${proof.path.slice(0, 200)} is not on the default branch of ${repository}.`);
}

/**
 * Keeps a move's reply with why its proof did not hold, when it did not.
 * @param ports The ports.
 * @param context The step's context.
 * @param text Triage's reply.
 * @param verdict Triage's move.
 * @param signal Stops the forge call.
 * @returns The reply, or the failure to read the stored state.
 */
async function checkedMove(
  ports: CardPorts,
  context: StepContext,
  text: string,
  verdict: TriageVerdict,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Confirmed>, CallFailure>> {
  const why = await disproof(ports, context, verdict, signal);
  if (!why.ok) return why;
  return ok({
    text,
    unconfirmed: [],
    ...(why.value === undefined ? {} : { disproved: why.value }),
  });
}

/**
 * Says how many facts a decline cited that could not be read.
 * @param count How many.
 * @returns The clause.
 */
function unreadableFacts(count: number): string {
  return count === 1
    ? 'one fact it cited could not be read'
    : `${count} facts it cited could not be read`;
}

/**
 * Reads the commit a decline's commits must be on: for a replay, the base it was pinned to, so it judges the tree its run read; otherwise the default branch's head now.
 * @param ports The ports.
 * @param context The step's context.
 * @param seen The run's state at triage.
 * @param signal Stops the forge call.
 * @returns The commit, undefined when the head could not be read, or a temporary failure.
 */
async function tipOf(
  ports: CardPorts,
  context: StepContext,
  seen: z.infer<typeof Seen>,
  signal: AbortSignal,
): Promise<Result<string | undefined, CallFailure>> {
  const replay = await ports.replay(context);
  if (!replay.ok) return replay;
  if (replay.value && seen.input.base !== null) return ok(seen.input.base);
  const forge = forgeOf(ports, seen.project.mount);
  if (!forge.ok) return forge;
  const { repository, defaultBranch } = seen.project;
  const head = await forge.value.head(repository, defaultBranch, signal);
  if (!head.ok && head.error.retry === 'temporary') return head;
  return ok(head.ok ? head.value : undefined);
}

/**
 * Asks for the review a "review" decision names, checks the file a "move" names as its proof, and checks the facts a "nothing" decline or a proposed close rests on before the run acts on it: each commit it cites must be in the project's repository and on its default branch, read through the forge, or for a replay on the base it was pinned to, and any other fact it cites cannot be checked here, so it is listed, as is a fact that could not be read. A decline that cites no fact, and every other decision, passes as it is. A temporary forge failure is returned, so the step is tried again; anything else that cannot be confirmed is listed.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply Triage's reply.
 * @param signal Stops the forge calls.
 * @returns The reply with the commits that could not be confirmed or the review's outcome, or a temporary failure.
 */
export async function confirmed(
  ports: CardPorts,
  context: StepContext,
  reply: Reply,
  signal: AbortSignal,
): Promise<Result<z.infer<typeof Confirmed>, CallFailure>> {
  const json = replyJson(reply.text);
  const verdict = parseTriage(json.ok ? json.value : undefined);
  if (verdict.decision === 'review' && verdict.pull !== undefined)
    return requested(ports, context, reply.text, verdict.pull, signal);
  if (verdict.decision === 'move') return checkedMove(ports, context, reply.text, verdict, signal);
  const closing = verdict.decision === 'person' && verdict.close !== undefined;
  if (verdict.decision !== 'nothing' && !closing) return ok({ text: reply.text, unconfirmed: [] });
  const commits = verdict.facts.flatMap((fact) => (fact.kind === 'commit' ? [fact] : []));
  const unconfirmed = verdict.facts.flatMap((fact) =>
    fact.kind === 'commit' ? [] : [`${factName(fact)} cannot be checked at triage`],
  );
  if (verdict.unreadable > 0) unconfirmed.push(unreadableFacts(verdict.unreadable));
  if (commits.length === 0) return ok({ text: reply.text, unconfirmed });
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const { project } = stored.value;
  const forge = forgeOf(ports, project.mount);
  if (!forge.ok) return forge;
  const tip = await tipOf(ports, context, stored.value, signal);
  if (!tip.ok) return tip;
  for (const fact of commits) {
    const short = fact.sha.slice(0, 12);
    const compare = forge.value.contains;
    if (fact.repository.toLowerCase() !== project.repository.toLowerCase()) {
      unconfirmed.push(`${short} is in ${fact.repository}, not in ${project.repository}`);
      continue;
    }
    if (tip.value === undefined || compare === undefined) {
      unconfirmed.push(`${short} could not be compared with ${project.defaultBranch}`);
      continue;
    }
    const held = await compare(project.repository, fact.sha, tip.value, signal);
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

/** What the planner hears when triage declined a scanner finding with no fact Edgar could check. */
const unprovenNote =
  'Triage declined this scanner finding without a fact Edgar could check, so the card is worked. Read the code: decline in the plan only with the evidence you find there.';

/**
 * Says why a card is worked: triage's reason, and when its decline did not hold, why not.
 * @param reason Triage's reason.
 * @param unconfirmed What a decline cited that could not be confirmed.
 * @param overruled Whether the decline cited what could not be confirmed, was a finding's decline citing nothing, or was a wait triage may not take.
 * @returns The reason the planner reads.
 */
function workedReason(
  reason: string,
  unconfirmed: readonly string[],
  overruled: { readonly refuted: boolean; readonly unproven: boolean; readonly unwaited?: boolean },
): string {
  if (overruled.unproven) return `${reason}\n\n${unprovenNote}`;
  if (overruled.unwaited === true) return `${reason}\n\n${unwaitedNote}`;
  if (!overruled.refuted) return reason;
  return `${reason}\n\nTriage declined the card as already done, but Edgar could not confirm it: ${unconfirmed.join('; ')}. So the card is worked.`;
}

/**
 * Tells whether the run's card is a scanner finding, which a "nothing" may end only with a commit Edgar confirmed.
 * @param seen The seen state.
 * @returns True for a card that holds findings.
 */
function isFinding(seen: z.infer<typeof Seen>): boolean {
  return (seen.input.item.findings ?? []).length > 0;
}

/** Why a card is worked when triage asked to wait for a run it may not wait for. */
const unwaitedNote =
  'Triage asked to wait for another run, but no open card it names is waiting to plan, or this run has waited as often as it may. So the card is worked.';

/** Why the run ends on a person when the finding's mount could close it when it was asked and no longer can. */
const unclosedReason =
  'A person chose to close this finding in its scanner, but its mount no longer lets Edgar close findings. A person must close it there';

/**
 * Ends the run on a decline: the reason goes on the card, and for "person" also where questions go.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment and notice join.
 * @param seen The seen state.
 * @param decision Nothing to change, or a person must act.
 * @param reason Why.
 * @param ask What the person must do in one sentence, when triage said it.
 * @returns The jump that ends the run.
 */
async function declined(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  decision: 'nothing' | 'person',
  reason: string,
  ask?: string,
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  const found = problem(errors, 'error_flow_declined', { step: 'triage', reason });
  if (decision === 'person')
    await ports.notify(context, declinedNotice(seen.input, reason, ask), 'declined');
  return halted(ports, context, seen, declinedText('triage', reason), found);
}

/**
 * Follows triage's "person": a proposed close is taken when the mount can close it and every fact triage cited checked out, since closing a finding on a reading nothing proved could hide a real one; any other card ends with what a person must do, since only a person can do it and asking whether to work on it adds nothing.
 * @param ports The ports.
 * @param context The step's context, whose transaction the decision or comment joins.
 * @param seen The seen state.
 * @param verdict Triage's reason, the act it names and the close it proposes.
 * @param proven Whether triage cited facts and every one checked out.
 * @returns The question the wait holds, or the jump that ends the run.
 */
async function personHandled(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  verdict: Pick<TriageVerdict, 'reason' | 'ask' | 'close'>,
  proven: boolean,
): Promise<z.infer<typeof Asking> | Jump<'ended', z.infer<typeof Halt>>> {
  const { reason, ask, close } = verdict;
  const asking = proven ? await closeOffered(ports, context, seen, reason, close) : undefined;
  if (asking !== undefined) return asking;
  return declined(ports, context, seen, 'person', reason, ask);
}

/**
 * Ends the run on a review Edgar asked for: the card hears where the review goes, the card moves nowhere, and the run ends done with the pull request's link, since asking was the card's whole ask. A review it could not ask for goes to a person with why.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param seen The seen state.
 * @param reason Triage's reason.
 * @param review The pull request's link, or why Edgar could not ask; none when the check never ran.
 * @returns The jump that ends the run.
 */
async function handedToReview(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  reason: string,
  review: z.infer<typeof Confirmed>['review'],
): Promise<Jump<'ended', z.infer<typeof Halt> | z.infer<typeof Handed>>> {
  if (review === undefined || 'refused' in review) {
    const why = review === undefined ? 'the request was never made' : review.refused;
    const told = `${sentence(reason)} Edgar could not ask for that review: ${why}`;
    return declined(ports, context, seen, 'person', told);
  }
  await comment(ports, context, seen, 'ended', reviewAskedText(review.link));
  return new Jump('ended', { handed: { link: review.url ?? review.link } });
}

/**
 * Works the card: it moves to its working stage, and the run goes on to the analysis or the plan.
 * @param ports The ports.
 * @param context The step's context, whose transaction the stage joins.
 * @param state The triaged state.
 * @returns The jump to the next step.
 */
async function worked(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
): Promise<Jump<'analyze' | 'plan', z.infer<typeof Triaged>>> {
  await moved(ports, context, state, 'working');
  return new Jump(afterTriage(state.project), state);
}

/**
 * Acts on a move: the finding goes to the project triage named and this run ends, or the card is worked here when it cannot go there.
 * @param ports The ports.
 * @param context The step's context, whose transaction the move joins.
 * @param seen The seen state.
 * @param verdict Triage's decision.
 * @returns The jump that ends the run or works the card, or the failure.
 */
async function movedOrWorked(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  verdict: TriageVerdict,
): Promise<
  Result<
    Jump<'analyze' | 'plan' | 'ended', z.infer<typeof Triaged> | z.infer<typeof Moved>>,
    CallFailure
  >
> {
  const over = await handedOver(ports, context, seen, verdict.reason, verdict.project);
  if (!over.ok) return over;
  if (over.value instanceof Jump) return ok(over.value);
  const facts = [...verdict.facts];
  return ok(await worked(ports, context, { ...seen, reason: over.value, replan: null, facts }));
}

/** Where triage's answer leads: the plan, the end of the run, triage again, or the wait for an earlier run. */
type TriagedJump = Jump<
  'analyze' | 'plan' | 'ended' | 'triage' | 'triage-wait',
  | z.infer<typeof Triaged>
  | z.infer<typeof Halt>
  | z.infer<typeof Handed>
  | z.infer<typeof Moved>
  | z.infer<typeof Seen>
>;

/**
 * Sends a move whose proof did not hold back to triage once, with why, as an unreadable reply goes back; a second answer stands as triage gives it, so no card goes round.
 * @param reply Triage's reply, with why its move's proof did not hold.
 * @param seen The state triage was stored with, which tells whether this reply is already the second try.
 * @returns The jump back to triage, or undefined when the reply stands.
 */
function disprovedAgain(
  reply: z.infer<typeof Confirmed>,
  seen: z.infer<typeof Seen>,
): Jump<'triage', z.infer<typeof Seen>> | undefined {
  if (reply.disproved === undefined || seen.reask?.step === 'triage') return undefined;
  const problems = [`proof: ${reply.disproved}`.slice(0, 300)];
  return new Jump('triage', {
    ...seen,
    reask: { step: 'triage', problems, reply: reply.text.slice(0, reaskReplyLimit) },
  });
}

/**
 * Reads triage's answer: "work" goes on to the plan, and "nothing" tells the card why and ends the run, unless a commit it cites could not be confirmed on the default branch, or the card is a scanner finding and the decline cites no fact, when the card is worked instead; "person" asks a person on a team card, whether to close the finding in its scanner when triage proposed that and its mount can, else whether to work on it after all or stop, and on an outside author's card tells the card why and ends the run; "review" tells the card the review it asked for is on the pull request and ends the run done, or goes to a person when Edgar could not ask for it; "move" hands a finding to the project it names, or works it here when it cannot go there, and goes back to triage once first when its proof did not hold; "wait" waits on time for the earlier run it names and triages again, telling nobody, and is worked with its reason when that run planned, ended or is not listed, or the run waited `waitLimit` times. No person is asked first, since an assigned card means go. A reply that cannot be read goes back to triage once, and a second one counts as "person", so it waits on a person and is never declined.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment or question joins.
 * @param reply Triage's reply.
 * @returns The question before the wait, the jump to the plan, the jump back to triage, or the jump that ends the run.
 */
export async function triaged(
  ports: CardPorts,
  context: LocalContext,
  reply: z.infer<typeof Confirmed>,
): Promise<Result<z.infer<typeof Asking> | TriagedJump, CallFailure>> {
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const read = reread('triage', reply, TriageAnswer, stored.value);
  if (read.ok && read.value instanceof Jump) return ok(read.value);
  const proofless = disprovedAgain(reply, stored.value);
  if (proofless !== undefined) return ok(proofless);
  const { reask: _reask, ...seen } = stored.value;
  const json = replyJson(reply.text);
  const verdict = parseTriage(json.ok ? json.value : undefined);
  const { decision, reason, facts } = verdict;
  const unproven = decision === 'nothing' && isFinding(seen) && facts.length === 0;
  const refuted = decision === 'nothing' && reply.unconfirmed.length > 0;
  const unwaitable = decision === 'wait' && !waitable(seen, verdict.run);
  const acted = refuted || unproven || unwaitable ? 'work' : decision;
  switch (acted) {
    case 'work': {
      const why = workedReason(reason, reply.unconfirmed, {
        refuted,
        unproven,
        unwaited: unwaitable,
      });
      return ok(
        await worked(ports, context, { ...seen, reason: why, replan: null, facts: [...facts] }),
      );
    }
    case 'person': {
      const proven = facts.length > 0 && reply.unconfirmed.length === 0;
      return ok(await personHandled(ports, context, seen, verdict, proven));
    }
    case 'nothing':
      return ok(await declined(ports, context, seen, acted, reason));
    case 'review':
      return ok(await handedToReview(ports, context, seen, reason, reply.review));
    case 'move':
      return movedOrWorked(ports, context, seen, verdict);
    case 'wait':
      return ok(new Jump('triage-wait', { ...seen, waits: (seen.waits ?? 0) + 1 }));
    default:
      acted satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Follows a person's answer to triage's question: close owes closing the finding in its scanner and ends the run, or declines the card when its mount no longer can; work goes on to the plan with the question and the person's instruction in triage's reason; stop tells the card and ends the run.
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
  const { question, close, ...seen } = state.value;
  if (answer.answer === 'close' && close !== undefined) {
    const ended = await closed(ports, context, seen, close, answer.text);
    return ok(ended ?? (await declined(ports, context, seen, 'person', unclosedReason)));
  }
  if (answer.answer === 'work') {
    await moved(ports, context, seen, 'working');
    const reason =
      answer.text === undefined ? question : `${question}\n\nA person answered: ${answer.text}`;
    return ok(new Jump(afterTriage(seen.project), { ...seen, reason, replan: null }));
  }
  const found = problem(errors, 'error_flow_stopped', { step: 'the question from triage' });
  return ok(await halted(ports, context, seen, stoppedText, found));
}
