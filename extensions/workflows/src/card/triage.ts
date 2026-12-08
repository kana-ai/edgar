import {
  ok,
  operationId,
  problem,
  upstreamId,
  type CallFailure,
  type Result,
  type UpstreamId,
} from '@edgar/core';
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
import { closable, closedInPart, closeOffered, closed } from './close';
import { handedOver, moveNamed } from './move';
import { heldOf, overlapBudget, overlapCheckSeconds, released, runHolder, sameRun } from './claim';
import { closeChecked, closeFields, disproof, isFinding, unconfirmedCommits } from './proof';
import { forgeOf } from './push';
import {
  Asking,
  reaskReplyLimit,
  Seen,
  type AskAnswer,
  type Reask,
  type Halt,
  type Handed,
  type Moved,
  type OtherCard,
  type Triaged,
  type ProjectFacts,
} from '../shared/state';
import { comment, halted, moved } from './tracker';
import { carried, replyJson, Reply, reread } from '../shared/reply';
import {
  factName,
  namesCard,
  parseTriage,
  TriageAnswer,
  waitable,
  waitSeconds,
  type PersonNeeds,
  type TriageVerdict,
} from '../verdicts/triage';

/** A triage reply, with each commit a decline cites that Edgar could not confirm on the project's default branch, a reply stored before the check read as none, for a review, the link of the pull request Edgar asked to review with its address, which a reply stored before it lacks, or why it could not ask, for a move, why its proof did not hold, absent when it held, could not be checked or was never checked, and, for a proposed close, whether every proof line held and every commit it cites is on the default branch and its lines quote every finding's own places, absent when not or for a reply stored before the check, the findings it quotes when it quotes only some, and why not. */
export const Confirmed = Reply.extend({
  unconfirmed: z.array(z.string().min(1).max(300)).max(20).default([]),
  disproved: z.string().min(1).max(300).optional(),
  proven: z.boolean().optional(),
  quoted: z.array(upstreamId).max(20).optional(),
  unproven: z.string().min(1).max(300).optional(),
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
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const why = await disproof(ports, stored.value, verdict.project, verdict.proof, signal);
  return ok({ text, unconfirmed: [], ...(why === undefined ? {} : { disproved: why }) });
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
 * Asks for the review a "review" decision names, checks the file a "move" names as its proof, and checks a "nothing" decline or a proposed close before the run acts on it. Each commit either cites must be confirmed; any other fact a decline cites cannot be checked here, so it is listed, as is a fact that could not be read. A close is proven only when every line of its proof holds on the default branch and every commit it cites is confirmed, since its proof lines, not its other facts, show the code. Every other decision passes as it is. A temporary forge failure is returned, so the step is tried again.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply Triage's reply.
 * @param signal Stops the forge calls.
 * @returns The reply with what could not be confirmed, whether a close is proven, or the review's outcome, or a temporary failure.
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
  const unchecked = verdict.facts.flatMap((fact) =>
    fact.kind === 'commit' ? [] : [`${factName(fact)} cannot be checked at triage`],
  );
  if (verdict.unreadable > 0) unchecked.push(unreadableFacts(verdict.unreadable));
  if (commits.length === 0 && !closing) return ok({ text: reply.text, unconfirmed: unchecked });
  const stored = await carried(ports, context, 'triage', Seen);
  if (!stored.ok) return stored;
  const failed = await unconfirmedCommits(ports, context, stored.value, commits, signal);
  if (!failed.ok) return failed;
  const unconfirmed = [...unchecked, ...failed.value];
  if (!closing || verdict.close === undefined) return ok({ text: reply.text, unconfirmed });
  if (failed.value.length > 0) {
    const why = `A commit it cites could not be confirmed: ${failed.value.join('; ')}`;
    return ok({ text: reply.text, unconfirmed, unproven: why.slice(0, 300) });
  }
  const checked = await closeChecked(ports, stored.value, verdict.close, signal);
  if (!checked.ok) return checked;
  return ok({ text: reply.text, unconfirmed, ...closeFields(stored.value.input, checked.value) });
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

/** Why a card is worked when triage asked to wait for a run it may not wait for. */
const unwaitedNote =
  'Triage asked to wait for another run, but no open card it names is waiting to plan, or this run has waited as often as it may. So the card is worked.';

/** Why the run ends on a person when the finding's mount could close it when it was asked and no longer can. */
const unclosedReason =
  'A person chose to close this finding in its scanner, but its mount no longer lets Edgar close findings. A person must close it there';

/**
 * Ends the run on a decline: the reason goes on the card, and for "person" also where questions go; the card moves to done for "nothing", and to waiting, handed to the person who asked, for "person".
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
  const found = problem(errors, 'error_flow_declined', { reason });
  if (decision === 'person')
    await ports.notify(context, declinedNotice(seen.input, reason, ask), 'declined');
  const end = decision === 'nothing' ? 'done' : 'person';
  return halted(ports, context, seen, declinedText('triage', reason), found, undefined, end);
}

/**
 * Follows triage's "person": a proposed close is taken when the mount can close it and its proof held, since closing a finding on a reading nothing proved could hide a real one; an act that is only moving the card to one project it can go to is Edgar's own, so the card moves there, or is worked here when it cannot go; any other card ends with what a person must do, since only a person can do it and asking whether to work on it adds nothing.
 * @param ports The ports.
 * @param context The step's context, whose transaction the decision or comment joins.
 * @param seen The seen state.
 * @param verdict Triage's decision: its reason, the act it names, the project it names and the close it proposes.
 * @param proven Whether every line of the close's proof held and every commit it cites is on the default branch.
 * @returns The question the wait holds, the jump that moves, works or ends the run, or the failure.
 */
async function personHandled(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  verdict: TriageVerdict,
  proven: boolean,
): Promise<Result<z.infer<typeof Asking> | TriagedJump, CallFailure>> {
  const { reason, ask, close } = verdict;
  const asking = proven ? await closeOffered(ports, context, seen, reason, close) : undefined;
  if (asking !== undefined) return ok(asking);
  const project = moveNamed(`${ask ?? ''} ${reason}`, seen.movable);
  if (project !== undefined) return movedOrWorked(ports, context, seen, { ...verdict, project });
  return ok(await declined(ports, context, seen, 'person', reason, ask));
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
 * Works the card: it moves to its working stage and back to Edgar when an EDGAR run handed it to a person who still has it, and the run goes on to the analysis or the plan.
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
  await moved(ports, context, state, 'working', 'edgar');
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

/** What triage hears when it said "person" on a finding its scanner can close, with no close. */
const personRules = [
  'decision: "person" is only for an act Edgar cannot do, such as a setting in a console, a credential, money or another team\'s system.',
  'A finding you judged wrong ("inaccurate") or unused ("unused") carries "close" with its proof lines; a finding that is real is "work".',
];

/** What triage hears when its "person" asks to accept or record a risk on a finding that has a fix or that its scanner can close. */
const holdRule =
  "Follow the finding's ticket and fix it: upgrade to the fixed release and move every consumer to it (override or pin, patch to its API, test). A recorded hold or risk acceptance never ends the work.";

/** What a "person" may need that only a person holds, so triage is never sent back for it: access such as a credential or an admin or console setting, money, production, or an act that cannot be undone. */
const personOnly: ReadonlySet<PersonNeeds> = new Set([
  'access',
  'money',
  'production',
  'irreversible',
]);

/** What becomes of a "person" on a team's scanner finding: sent back to triage once with what to change, worked, or left as it is. */
interface PersonCheck {
  readonly back?: readonly string[];
  readonly work?: string;
  readonly part?: readonly UpstreamId[];
}

/**
 * Says why a proposed close cannot be taken though the finding's scanner can close findings: the scanner does not take a close for that reason, or its proof or a commit did not hold.
 * @param ports The ports.
 * @param context The step's context.
 * @param seen The state.
 * @param reply Triage's reply, with whether the close is proven.
 * @param close The close proposed.
 * @returns Why, or undefined when it can be taken.
 */
async function closeRefused(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  reply: z.infer<typeof Confirmed>,
  close: NonNullable<TriageVerdict['close']>,
): Promise<string | undefined> {
  if (!(await closable(ports, context, seen.input, close.reason)))
    return "This finding's scanner does not take a close for that reason.";
  return reply.proven === true ? undefined : (reply.unproven ?? 'Its proof was not checked.');
}

/**
 * Checks a "person" on a team's scanner finding, since Edgar asks a person only for an act nothing else can do: a close of only some findings is taken when the scanner takes its reason; a close that cannot be taken, a "person" with no close on a finding its scanner can close, and a "person" to accept or record a risk each go back to triage once a run; a second time, and at once for a finding with a fix, the card is worked. A "person" for an act only a person can do, such as access, money, production or an act that cannot be undone, is handed on at once, and a card with no fix whose scanner cannot close findings and asks no risk is left as it is.
 * @param ports The ports.
 * @param context The step's context.
 * @param seen The state, with how many times triage was sent back.
 * @param reply Triage's reply.
 * @param verdict Triage's decision.
 * @returns What to tell triage, why the card is worked, or undefined to read the reply as it is.
 */
async function personChecked(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  reply: z.infer<typeof Confirmed>,
  verdict: TriageVerdict,
): Promise<PersonCheck | undefined> {
  if (verdict.decision !== 'person' || seen.input.trust !== 'team' || !isFinding(seen))
    return undefined;
  if (verdict.needs !== undefined && personOnly.has(verdict.needs)) return undefined;
  const { close } = verdict;
  const canClose = await ports.closable(context, 'inaccurate');
  const holds = verdict.needs === 'risk';
  const takes =
    close !== undefined && canClose && (await closable(ports, context, seen.input, close.reason));
  if (takes && reply.quoted !== undefined && reply.quoted.length > 0) return { part: reply.quoted };
  const refused =
    close !== undefined && canClose
      ? await closeRefused(ports, context, seen, reply, close)
      : undefined;
  const back = [
    ...(refused === undefined ? [] : [`close: ${refused}`]),
    ...(close === undefined && canClose ? personRules : []),
    ...(holds ? [holdRule] : []),
  ];
  if (seen.retriaged === undefined && back.length > 0) return { back };
  if (close !== undefined && canClose && refused === undefined) return undefined;
  if (refused !== undefined)
    return {
      work: `Triage proposed closing this finding, but Edgar could not take it: ${refused} So the card is worked.`,
    };
  if (holds)
    return {
      work: 'Triage asked a person to accept or record a risk on a finding Edgar can fix. A recorded hold never ends the work, so the card is worked.',
    };
  const fixable = [seen.input.item, ...seen.input.riders].some((item) => item.fixable === true);
  return seen.retriaged === undefined && !fixable ? undefined : { work: personWork };
}

/** Why a "person" on a scanner finding is worked when the finding has a fix or triage was already sent back once. */
const personWork =
  'Triage handed this finding to a person, but it names no act only a person can do, such as access, money, production or an act that cannot be undone. The finding has a fix or triage was already asked once, so the card is worked.';

/** Where triage's answer leads: the plan, the end of the run, triage again, the wait for an earlier run to plan, or the wait on a live earlier run a refused decline named. */
type TriagedJump = Jump<
  'analyze' | 'plan' | 'ended' | 'triage' | 'triage-wait' | 'named-wait',
  | z.infer<typeof Triaged>
  | z.infer<typeof Halt>
  | z.infer<typeof Handed>
  | z.infer<typeof Moved>
  | z.infer<typeof Seen>
>;

/** Why a card is worked when triage declined it because the code is in another project, after it was asked once to move it with a proof. */
const elsewhereNote =
  'Triage declined this card because the code is in another project, but did not move it there with a proof. A card is never declined only because its code may be elsewhere, so it is worked here.';

/** What triage is told when it declined a card because the code is in another project, and the card can go to another project. */
const elsewhereAsk =
  'decision: a decline because the code is in another project is not allowed. Decide "move" with "proof" when you found the code in one of the projects listed, or "work".';

/** What triage is told when it declined a card because the code is in another project, and no other project can take the card. */
const nowhereAsk =
  'decision: a decline because the code is in another project is not allowed, and no other project of this workspace can take this card. Decide "work", or "nothing" without "elsewhere" when your facts show that no change is needed anywhere.';

/**
 * Tells whether triage declined a card because its code is in another project, which it says with "elsewhere": true, whether or not any project can take it; a reason that only names a project is not read as such, since a name such as "api" is also a plain word.
 * @param verdict Triage's decision.
 * @returns True for such a decline.
 */
function declinedElsewhere(verdict: TriageVerdict): boolean {
  if (verdict.decision !== 'nothing' && verdict.decision !== 'person') return false;
  return verdict.elsewhere === true;
}

/**
 * Sends triage back once, as an unreadable reply goes back: a move whose proof did not hold, with why, and a decline because the code is elsewhere, asking for a move with a proof or work, or, when no project can take the card, for work or a decline whose facts show nothing anywhere needs a change. A second answer is not sent back, so no card goes round.
 * @param reply Triage's reply, with why its move's proof did not hold.
 * @param stored The state triage was stored with, which tells whether this reply is already the second try.
 * @param verdict Triage's decision.
 * @returns The jump back to triage, or undefined when the reply is read as it is.
 */
function sentBack(
  reply: z.infer<typeof Confirmed>,
  stored: z.infer<typeof Seen>,
  verdict: TriageVerdict,
): Jump<'triage', z.infer<typeof Seen>> | undefined {
  if (stored.reask?.step === 'triage') return undefined;
  const moved = verdict.decision === 'move' && reply.disproved !== undefined;
  const problem = moved
    ? `proof: ${reply.disproved ?? ''}`
    : declinedElsewhere(verdict)
      ? stored.movable.length === 0
        ? nowhereAsk
        : elsewhereAsk
      : undefined;
  if (problem === undefined) return undefined;
  const reask = {
    step: 'triage',
    problems: [problem.slice(0, 300)],
    reply: reply.text.slice(0, reaskReplyLimit),
  };
  return new Jump('triage', { ...stored, reask });
}

/** The decision Edgar acts on and the reason it carries. */
interface Ruling {
  readonly acted: TriageVerdict['decision'];
  readonly why: string;
}

/**
 * Sends triage back with what to change, counted so it happens once a run; when triage's own send-back, for a reply it could not read or a decline because the code is elsewhere, was already spent, what to change goes in it, so that one stays spent too.
 * @param reply Triage's reply.
 * @param seen The state.
 * @param problems What triage must change.
 * @param reask Triage's own send-back, when it was spent.
 * @returns The jump back to triage.
 */
function retriage(
  reply: z.infer<typeof Confirmed>,
  seen: z.infer<typeof Seen>,
  problems: readonly string[],
  reask: Reask | undefined,
): Jump<'triage', z.infer<typeof Seen>> {
  const retold = {
    problems: problems.map((problem) => problem.slice(0, 300)),
    reply: reply.text.slice(0, reaskReplyLimit),
  };
  if (reask === undefined) return new Jump('triage', { ...seen, retriaged: 1, retriage: retold });
  return new Jump('triage', { ...seen, retriaged: 1, reask: { ...reask, ...retold } });
}

/**
 * Reads what triage's answer becomes once Edgar checked it: the card is worked, with triage's reason and why, when a finding's "nothing" cites no fact, a wait may not be taken, a "nothing" cites a commit Edgar could not confirm, a move's proof still did not hold after triage was asked again, or a decline that says the code is elsewhere was given again; otherwise the decision stands.
 * @param verdict Triage's decision.
 * @param reply Triage's reply, with what Edgar could not confirm.
 * @param seen The state.
 * @returns The decision Edgar acts on and the reason it carries.
 */
function ruling(
  verdict: TriageVerdict,
  reply: z.infer<typeof Confirmed>,
  seen: z.infer<typeof Seen>,
): Ruling {
  const { decision, reason, facts } = verdict;
  const notes = [
    decision === 'nothing' && isFinding(seen) && facts.length === 0 ? unprovenNote : undefined,
    decision === 'wait' && !waitable(seen, verdict.run) ? unwaitedNote : undefined,
    decision === 'nothing' && reply.unconfirmed.length > 0
      ? `Triage declined the card as already done, but Edgar could not confirm it: ${reply.unconfirmed.join('; ')}. So the card is worked.`
      : undefined,
    decision === 'move' && reply.disproved !== undefined
      ? `Triage moved the card to ${verdict.project ?? 'another project'}, but Edgar could not prove the code is there: ${reply.disproved} So the card is worked here.`
      : undefined,
    declinedElsewhere(verdict) ? elsewhereNote : undefined,
  ];
  const note = notes.find((entry) => entry !== undefined);
  return note === undefined
    ? { acted: decision, why: reason }
    : { acted: 'work', why: `${reason}\n\n${note}` };
}

/**
 * Reads triage's answer: "work" goes on to the plan, and "nothing" tells the card why and ends the run, unless a commit it cites could not be confirmed on the default branch, or the card is a scanner finding and the decline cites no fact, when the card is worked instead; "person" closes the finding in its scanner on a team card when triage proposed it with a proof that held and its mount can, the main card and each other finding its batch carries, and otherwise tells the card what a person must do and ends the run; "review" tells the card the review it asked for is on the pull request and ends the run done, or goes to a person when Edgar could not ask for it; "move" hands a finding to the project it names, or works it here when it cannot go there, and goes back to triage once first when its proof did not hold, and is worked here when it still does not; a "nothing" or "person" with "elsewhere": true goes back once for a move with a proof or work, and is worked when triage gives it again; "wait" waits on time for the earlier run it names and triages again, telling nobody, and is worked with its reason when that run planned, ended or is not listed, or the run waited `waitLimit` times; a scanner finding's "nothing" Edgar refuses for want of a fact it could check, which names a live earlier run, waits on that run before it is worked, as `heldOrWorked` says. No person is asked first, since an assigned card means go. A reply that cannot be read goes back to triage once, and a second one counts as "person", so it waits on a person and is never declined.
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
  const json = replyJson(reply.text);
  const verdict = parseTriage(json.ok ? json.value : undefined);
  const back = sentBack(reply, stored.value, verdict);
  if (back !== undefined) return ok(back);
  const { reask: _reask, retriage: _retriage, ...seen } = stored.value;
  const { reason } = verdict;
  const check = await personChecked(ports, context, seen, reply, verdict);
  if (check?.back !== undefined) return ok(retriage(reply, seen, check.back, stored.value.reask));
  const part =
    check?.part === undefined || verdict.close === undefined
      ? undefined
      : await closedInPart(ports, context, seen, verdict.close, check.part);
  const note = check?.work ?? part;
  const work: Ruling | undefined =
    note === undefined ? undefined : { acted: 'work', why: `${reason}\n\n${note}` };
  return acting(ports, context, { seen, reply, verdict }, work ?? ruling(verdict, reply, seen));
}

/** What triage answered, once read: the state it was stored with, rid of its send-backs, its reply, and its decision. */
interface Answered {
  readonly seen: z.infer<typeof Seen>;
  readonly reply: z.infer<typeof Confirmed>;
  readonly verdict: TriageVerdict;
}

/**
 * Acts on the decision Edgar took from triage's answer, as `triaged` says.
 * @param ports The ports.
 * @param context The step's context.
 * @param answered What triage answered.
 * @param taken The decision Edgar acts on and the reason it carries.
 * @returns Where the run goes, or the failure.
 */
async function acting(
  ports: CardPorts,
  context: LocalContext,
  answered: Answered,
  taken: Ruling,
): Promise<Result<z.infer<typeof Asking> | TriagedJump, CallFailure>> {
  const { seen, reply, verdict } = answered;
  const { acted, why } = taken;
  switch (acted) {
    case 'work':
      return heldOrWorked(ports, context, seen, verdict, why);
    case 'person':
      return personHandled(ports, context, seen, verdict, reply.proven === true);
    case 'nothing':
      return ok(await declined(ports, context, seen, acted, verdict.reason));
    case 'review':
      return ok(await handedToReview(ports, context, seen, verdict.reason, reply.review));
    case 'move':
      return movedOrWorked(ports, context, seen, verdict);
    case 'wait':
      return ok(new Jump('triage-wait', { ...seen, ...waitFor(ports, seen, verdict) }));
    default:
      acted satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * What a wait for an earlier run to plan keeps: one more wait counted, and, for the run page, the run triage named and when triage reads again.
 * @param ports The ports, for the time.
 * @param seen The state.
 * @param verdict Triage's "wait".
 * @returns The fields the wait's state takes.
 */
function waitFor(
  ports: CardPorts,
  seen: z.infer<typeof Seen>,
  verdict: TriageVerdict,
): Pick<z.infer<typeof Seen>, 'waits' | 'holding'> {
  const { run } = verdict;
  const named = run === undefined ? [] : seen.others.filter((other) => namesCard(other, run));
  const by = named.map((other) => runHolder(other, 'named'));
  return { waits: (seen.waits ?? 0) + 1, holding: heldOf(ports, waitSeconds, by) };
}

/** A link written whole in a text, up to a space, a bracket or a quote. */
const linkPattern = /https?:\/\/[^\s<>()[\]{}"'`]+/g;

/**
 * The live earlier run a scanner finding's "nothing" names when Edgar refuses it for want of a fact it could check: the card it names exactly in its own "run", or by an exact link in its reason, as `namesCard` reads a name, among the open cards read afresh, whose run has opened no pull request yet; none for any other answer, and none for a replay, which is never held.
 * @param ports The ports.
 * @param context The step's context, whose transaction the read joins.
 * @param seen The state.
 * @param verdict Triage's decision.
 * @returns The named card, undefined, or the failure to tell a replay.
 */
async function namedLive(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  verdict: TriageVerdict,
): Promise<Result<OtherCard | undefined, CallFailure>> {
  if (verdict.decision !== 'nothing' || !isFinding(seen) || verdict.facts.length > 0)
    return ok(undefined);
  const links = [...verdict.reason.matchAll(linkPattern)].map(([link]) =>
    link.replace(/[.,;:!?]+$/, ''),
  );
  const names = [...(verdict.run === undefined ? [] : [verdict.run]), ...links];
  if (names.length === 0) return ok(undefined);
  const replay = await ports.replay(context);
  if (!replay.ok || replay.value) return replay.ok ? ok(undefined) : replay;
  const others = await ports.others(context);
  return ok(
    others.find(
      (other) => other.pull === undefined && names.some((name) => namesCard(other, name)),
    ),
  );
}

/**
 * Works the card, unless Edgar refused a scanner finding's "nothing" for want of a fact it could check and that "nothing" names a live earlier run, as `namedLive` says: the run then waits on that run silently, its deadline clock stopped, within the 3 days every overlap wait of the run shares, as `overlapBudget` counts them, and triages again once that run opened its pull request or ended, so no plan is paid for a change a live run may already make. Once the days are spent it is worked as before. It never ends the run as covered, which only the line checks before review and at the claim do, and never keeps the named run for the check after the plan, which waits only for a run triage waited for.
 * @param ports The ports.
 * @param context The step's context, whose transaction the read and the stage join.
 * @param seen The state.
 * @param verdict Triage's decision.
 * @param why The reason the worked card carries.
 * @returns The jump to the wait, or on to the analysis or the plan, or the failure to tell a replay.
 */
async function heldOrWorked(
  ports: CardPorts,
  context: LocalContext,
  seen: z.infer<typeof Seen>,
  verdict: TriageVerdict,
  why: string,
): Promise<
  Result<
    Jump<'analyze' | 'plan' | 'named-wait', z.infer<typeof Triaged | typeof Seen>>,
    CallFailure
  >
> {
  const named = await namedLive(ports, context, seen, verdict);
  if (!named.ok) return named;
  const budget = overlapBudget(ports, seen, named.value !== undefined);
  if (named.value !== undefined && budget.waits) {
    const { overlapWaited: _waited, overlapFrom: _from, ...rest } = seen;
    const holding = heldOf(ports, overlapCheckSeconds, [runHolder(named.value, 'named')]);
    return ok(new Jump('named-wait', { ...rest, ...budget.kept, holding }));
  }
  const facts = [...verdict.facts];
  const state = { ...seen, ...namedOf(verdict), reason: why, replan: null, facts };
  return ok(await worked(ports, context, state));
}

/**
 * After the wait on a live earlier run a refused decline named: reads the project's other open cards again; while that run is still open with no pull request, waits again, within the overlap days `overlapBudget` counts; once it opened its pull request or ended, or the days are spent, goes back to triage with the cards read again, with no record of the wait left, noting on the run's log a run that let it go; the run is matched by the same name the wait recorded, as `sameRun` says.
 * @param ports The ports.
 * @param context The step's context, whose transaction the read joins.
 * @returns The jump back to triage or to the wait, or the failure.
 */
export async function namedAgain(
  ports: CardPorts,
  context: LocalContext,
): Promise<Result<Jump<'triage' | 'named-wait', z.infer<typeof Seen>>, CallFailure>> {
  const stored = await carried(ports, context, 'named-wait', Seen);
  if (!stored.ok) return stored;
  const { holding, overlapWaited: _waited, overlapFrom: _from, ...rest } = stored.value;
  const others = [...(await ports.others(context))];
  const named = holding?.by ?? [];
  const holders = named.filter((holder) =>
    others.some((other) => other.pull === undefined && sameRun(holder, other)),
  );
  const budget = overlapBudget(ports, stored.value, holders.length > 0);
  const kept = { ...rest, ...budget.kept, others };
  if (budget.waits)
    return ok(
      new Jump('named-wait', { ...kept, holding: heldOf(ports, overlapCheckSeconds, holders) }),
    );
  if (holders.length === 0) released(ports, context, named);
  return ok(new Jump('triage', kept));
}

/**
 * The earlier run triage named in its own "run" when it decided "wait" and Edgar worked the card instead, since that run had planned, ended or was waited for enough, which the check after the plan waits for until it opens its pull request; none for any other decision, so a "nothing" Edgar refused, as unproven or unconfirmed, never comes back as a cover.
 * @param verdict Triage's decision.
 * @returns The named run, or nothing.
 */
function namedOf(verdict: TriageVerdict): { readonly namedRun?: string } {
  return verdict.decision === 'wait' && verdict.run !== undefined ? { namedRun: verdict.run } : {};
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
    await moved(ports, context, seen, 'working', 'edgar');
    const reason =
      answer.text === undefined ? question : `${question}\n\nA person answered: ${answer.text}`;
    return ok(new Jump(afterTriage(seen.project), { ...seen, reason, replan: null }));
  }
  const found = problem(errors, 'error_flow_stopped', { question: 'the question from triage' });
  return ok(await halted(ports, context, seen, stoppedText, found));
}
