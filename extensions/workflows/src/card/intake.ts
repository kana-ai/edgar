import {
  ok,
  operationId,
  problem,
  type CallFailure,
  type Result,
  type UpstreamId,
} from '@edgar/core';
import { Jump, type LocalContext } from '@edgar/engine';
import { z } from 'zod';
import { errors } from '../error';
import { declinedText, plain, sentence, settledText } from '../shared/messages';
import { closedAtOnce, closedInPart } from './close';
import { moveNamed, movedTo } from './move';
import {
  freeze,
  planWaitDays,
  planWaitLimit,
  type PlanAsk,
  type PlanDecline,
  type PlanMove,
  type PlanWait,
} from './plan';
import { isFinding, type PlanChecked } from './proof';
import { partPlanned, planReply, startParts } from './parts';
import type { CardPorts } from '../shared/ports';
import {
  Analysis,
  Deciding,
  type DecideAnswer,
  type Halt,
  type Moved,
  Planned,
  maxReplans,
  movesLeft,
  Seen,
  Triaged,
  type RunInput,
  PlanWaiting,
} from '../shared/state';
import { seenWrite } from '../verdicts/triage';
import { cardsOf, commentSlot, halted, moved, type CardEnd } from './tracker';
import { carried, Reply, reread } from '../shared/reply';

/**
 * The first step: owes the "seen" reaction before any model runs, and reads the project, its other open cards Edgar has runs for and where its finding can be moved; a run that is one part of a change another run planned goes straight to its checkout with the plan it was given, since that run saw the card, triaged and planned it.
 * @param ports The ports.
 * @param context The step's context, whose transaction the owed write joins.
 * @param input The run input.
 * @returns The run input, the project and the other cards, or a part's jump to its checkout.
 */
export async function seen(
  ports: CardPorts,
  context: LocalContext,
  input: RunInput,
): Promise<Result<z.infer<typeof Seen> | Jump<'slot', z.infer<typeof Planned>>, CallFailure>> {
  const project = await ports.project(context);
  if (!project.ok) return project;
  if (input.part !== undefined)
    return ok(
      new Jump(
        'slot',
        partPlanned(
          { input, project: project.value, others: [], recent: [], open: [], movable: [] },
          input.part,
        ),
      ),
    );
  for (const card of cardsOf(input)) {
    const operation =
      card.suffix === ''
        ? operationId(context.runId, 0)
        : operationId(`${context.runId}:seen${card.suffix}`, 0);
    await ports.owe(context, seenWrite(card.target, operation, ports.now()));
  }
  const others = [...(await ports.others(context))];
  const movable = movesLeft(input) ? [...(await ports.movable(context))] : [];
  return ok({ input, project: project.value, others, recent: [], open: [], movable });
}

/**
 * Ends the run on a planner's decline: cancelled as declined, its card moved by the decline's kind, or, when a person decided before this plan, as their decision, which the run page never reads as declined.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The triaged state.
 * @param reason The planner's reason.
 * @param end Where the decline leaves the card: done when the card needs no code change, or with a person when one must act.
 * @returns The jump that ends the run.
 */
async function declined(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  reason: string,
  end: CardEnd,
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  if (!(state.decisions ?? []).some((decision) => decision.by === undefined)) {
    const found = problem(errors, 'error_flow_declined', { reason });
    return halted(ports, context, state, declinedText('plan', reason), found, undefined, end);
  }
  const found = problem(errors, 'error_flow_decided', { reason });
  return halted(ports, context, state, settledText(reason), found);
}

/**
 * The state with the projects its card can go to as the workspace has them now, so a state stored before they were read, or before a person's card could go anywhere, still moves; a card that already made every move it may make goes nowhere.
 * @param ports The ports.
 * @param context The step's context, whose transaction the read joins.
 * @param state The state.
 * @returns The state with the projects.
 */
async function placed<S extends z.infer<typeof Seen>>(
  ports: CardPorts,
  context: LocalContext,
  state: S,
): Promise<S> {
  if (!movesLeft(state.input)) return { ...state, movable: [] };
  return { ...state, movable: [...(await ports.movable(context))] };
}

/** Where a move the planner found leads: the jump that ends the run, moved or with why, or the jump back to the planner. */
type Relocated =
  | Jump<'ended', z.infer<typeof Moved> | z.infer<typeof Halt>>
  | Jump<'plan', z.infer<typeof Triaged>>;

/**
 * Moves the card to the project the planner found its work belongs in, with triage's handover: the other project's run starts, the card hears where it went, and this run ends done. When it cannot go there, the planner is sent back once with where it can go, and a second time the run ends with why.
 * @param ports The ports.
 * @param context The step's context, whose transaction the move joins.
 * @param state The triaged state, with the projects the card can go to now.
 * @param project The project named.
 * @param reason Why the work belongs there, which the card is told.
 * @returns The jump that ends the run, the jump back to the planner, or the failure.
 */
async function relocated(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  project: string,
  reason: string,
): Promise<Result<Relocated, CallFailure>> {
  const over = await movedTo(ports, context, state, reason, project);
  if (!over.ok) return over;
  if (over.value instanceof Jump) return ok(over.value);
  if (state.moveRefused === undefined)
    return ok(new Jump('plan', { ...state, moveRefused: over.value }));
  return ok(await declined(ports, context, state, `${sentence(reason)} ${over.value}`, 'person'));
}

/**
 * Follows a planner that moves the card or declines it: a move whose proof held moves the card; a move whose proof did not hold, and a decline with "elsewhere": true, go back to the planner once, the decline even when no project can take the card, so the planner plans it here or declines it as needing no change anywhere; a decline that proposes a close whose proof held closes the finding as triage's close does; a team's scanner finding declined with nothing that proves it needs no change goes back once and then ends with what stopped the fix; any other decline ends the run declined.
 * @param ports The ports.
 * @param context The step's context, whose transaction the move or decline joins.
 * @param state The triaged state, with the projects the card can go to.
 * @param plan The planner's move or decline.
 * @param reply The planner's reply, with why its move's proof did not hold, or whether its close's proof held.
 * @returns The jump back to the planner, or the jump that ends the run.
 */
async function movedOrDeclined(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  plan: z.infer<typeof PlanMove> | z.infer<typeof PlanDecline>,
  reply: z.infer<typeof PlanChecked>,
): Promise<Result<Relocated, CallFailure>> {
  if ('move' in plan) {
    const { project, reason } = plan.move;
    if (reply.disproved === undefined) return relocated(ports, context, state, project, reason);
    const why = `${sentence(reason)} Its proof did not hold: ${reply.disproved}`;
    return unproved(ports, context, state, why);
  }
  if (plan.elsewhere === true) {
    const why = `${sentence(plan.decline)} A card goes to another project only by a move with a proof.`;
    return unproved(ports, context, state, why);
  }
  const closed = await closedAtOnce(ports, context, state, plan.close, reply.proven === true);
  if (closed !== undefined) return ok(closed);
  const part =
    plan.close !== undefined && reply.quoted !== undefined && reply.quoted.length > 0
      ? await closedInPart(ports, context, state, plan.close, reply.quoted)
      : undefined;
  const blocked = declineBlocked(state, reply, part);
  if (blocked !== undefined) return ok(await blockedDecline(ports, context, state, plan, blocked));
  return ok(await declined(ports, context, state, plan.decline, 'done'));
}

/** Why a decline of a finding that has a fixed version is not taken. */
const fixedDecline =
  'A finding of this card has a fixed version, so it is never declined: plan the upgrade to the fixed release and move every consumer to it.';

/** Why a decline of a finding with no proven close and no confirmed commit is not taken. */
const unprovenDecline =
  'A scanner finding is declined only with a close whose proof held or a commit on the default branch that already fixed it. Plan the change, cite that commit, or name the exact thing that blocks the fix.';

/**
 * Tells why a decline of a team's scanner finding is not taken: a commit on the default branch it cites settles it as already fixed, whatever else holds; otherwise a finding has a fixed version, or nothing proves the finding needs no change, neither a close whose proof held nor a commit on the default branch; a decline whose close covered some findings leaves the others to plan for.
 * @param state The triaged state.
 * @param reply The planner's reply, with what its close and commits proved.
 * @param part What the planner is told of the findings a close covered in part, if any.
 * @returns Why, or undefined when the decline is taken as before.
 */
function declineBlocked(
  state: z.infer<typeof Triaged>,
  reply: z.infer<typeof PlanChecked>,
  part: string | undefined,
): string | undefined {
  if (state.input.trust !== 'team' || !isFinding(state)) return undefined;
  const items = [state.input.item, ...state.input.riders];
  if (reply.confirmed === true) return undefined;
  if (items.some((item) => item.fixable === true)) return fixedDecline;
  return part ?? unprovenDecline;
}

/**
 * Sends a decline of a scanner finding that nothing proves back to the planner once, while the run may still plan again, and a second time ends the run declined with the blocker the planner named, so the card says what stopped the fix instead of ending done.
 * @param ports The ports.
 * @param context The step's context, whose transaction the decline joins.
 * @param state The triaged state.
 * @param plan The planner's decline.
 * @param why Why the decline is not taken.
 * @returns The jump back to the planner, or the jump that ends the run.
 */
async function blockedDecline(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  plan: z.infer<typeof PlanDecline>,
  why: string,
): Promise<Relocated> {
  if (state.declineRefused === undefined && (state.replan?.count ?? 0) < maxReplans)
    return new Jump('plan', { ...state, declineRefused: why });
  const blocker = `I could not fix this finding. What stopped me: ${sentence(plan.decline)}`;
  return declined(ports, context, state, blocker, 'person');
}

/**
 * Sends the planner back once when it moved the card without a proof that held, or declined it because the work belongs in another project, as a move Edgar cannot carry out goes back; a second time the run ends declined with why.
 * @param ports The ports.
 * @param context The step's context, whose transaction the decline joins.
 * @param state The triaged state.
 * @param why What the planner said, and why Edgar did not move the card.
 * @returns The jump back to the planner, or the jump that ends the run.
 */
async function unproved(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  why: string,
): Promise<Result<Relocated, CallFailure>> {
  if (state.moveRefused === undefined) return ok(new Jump('plan', { ...state, moveRefused: why }));
  return ok(await declined(ports, context, state, why, 'person'));
}

/** The most times one run sends its planner's questions back, for every reason together (a move without a proof, a value to type, an option Edgar took itself), before the planner must plan without asking once more. */
const ownDecisionLimit = 3;

/**
 * The wisest option of a planner's question that Edgar can carry out itself: the recommended one when it needs nothing beyond Edgar's own work, else the first that needs nothing.
 * @param asked The planner's question, options and recommendation.
 * @returns The option, or undefined when every option needs a person.
 */
function wisest(asked: PlanAsk): PlanAsk['options'][number] | undefined {
  const own = asked.options.filter((option) => option.needs === 'nothing');
  return own.find((option) => option.id === asked.recommended) ?? own[0];
}

/**
 * Settles a team card's planner question without asking anyone: an option that would move the card to a project it can go to sends the planner back once for a move with a proof, and is then weighed as any other option, never carried out as a move; an option that needs a person to type a value goes back to the planner once to look it up or plan without it; the wisest option Edgar can carry out itself is taken and kept as its own decision; these send-backs together stop at `ownDecisionLimit` a run, and past that, or when every option needs a person, the planner plans once more without asking, and a question after that ends the run with what only a person can do.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The triaged state, with the projects the card can go to now.
 * @param asked The planner's question, options and recommendation.
 * @returns The jump back to the planner, the jump that ends the run, or the failure.
 */
async function considered(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  asked: PlanAsk,
): Promise<Result<Relocated, CallFailure>> {
  const decisions = state.decisions ?? [];
  const spent = sentBack(state);
  const moving = asked.options.find(
    (option) => moveNamed(`${option.id} ${option.label}`, state.movable) !== undefined,
  );
  if (moving !== undefined && state.moveRefused === undefined && spent < ownDecisionLimit) {
    const why = `Your question offers "${plain(moving.label)}", which would move the card. A card goes to another project only by a move with a proof.`;
    return ok(new Jump('plan', { ...state, moveRefused: why }));
  }
  const typed = asked.options.some((option) => option.needs === 'input');
  if (typed && state.typedValueRefused === undefined && spent < ownDecisionLimit)
    return ok(new Jump('plan', { ...state, typedValueRefused: true as const }));
  const pick = wisest(asked);
  if (pick !== undefined && spent < ownDecisionLimit) {
    const decision = { question: asked.ask, answer: pick.label, by: 'edgar' } as const;
    return ok(new Jump('plan', { ...state, decisions: [...decisions, decision] }));
  }
  if (state.askLimitReached === undefined)
    return ok(new Jump('plan', { ...state, askLimitReached: true as const }));
  return ok(await declined(ports, context, state, handOff(asked), 'person'));
}

/**
 * How many times this run already sent its planner's questions back: each refusal of a move or a typed value, and each option Edgar took itself.
 * @param state The triaged state.
 * @returns The count.
 */
function sentBack(state: z.infer<typeof Triaged>): number {
  const own = (state.decisions ?? []).filter((entry) => entry.by === 'edgar').length;
  const refused = [state.moveRefused, state.typedValueRefused].filter((flag) => flag !== undefined);
  return own + refused.length;
}

/**
 * What a person must do when no option of the planner's question is one Edgar can carry out: each option and what it needs, as a statement, never a question.
 * @param asked The planner's question and options.
 * @returns The reason the run ends with.
 */
function handOff(asked: PlanAsk): string {
  const ways = asked.options.map(
    (option) => `${plain(option.label)} (needs ${option.needs ?? 'a person'})`,
  );
  return `Every way forward needs what only a person can give: ${ways.join('; ')}.`;
}

/**
 * Answers an outside author's card read-only and ends the run there, so nothing on such a card starts work or asks a person.
 * @param ports The ports.
 * @param context The step's context, whose transaction the answer joins.
 * @param target The card the answer goes on.
 * @param answer What the card is told: the plan's summary, or the planner's question.
 * @returns The jump that ends the run.
 */
async function answeredReadOnly(
  ports: CardPorts,
  context: LocalContext,
  target: UpstreamId,
  answer: string,
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  const write = {
    operationId: operationId(context.runId, 1),
    target,
    slot: commentSlot('answer', context.runId),
    desired: answer,
    queuedAt: ports.now(),
  } as const;
  await ports.owe(context, write);
  return new Jump('ended', { halt: problem(errors, 'error_flow_read_only') });
}

/**
 * Saves the plan and freezes the input and non-secret configuration; a planner blocked only by time waits for it and plans again, or ends the run declined when the time is more than `planWaitDays` days after its first wait; an outside author's card gets the plan, or the planner's question, as a read-only answer and the run ends declined there, before any person is asked; a planner's question on a team card is settled as a senior engineer would, by Edgar's own recommendation when it needs nothing from a person, and waits for a person's decision otherwise; a planner that moves the card to another project of the workspace with a proof that held has the card moved there, and one whose move's proof did not hold, or that declines naming exactly one project the card can go to, goes back once to move with a proof or plan here; a planner that declines otherwise tells the card why and ends the run, and a reply that does not match goes back to the planner once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the answer joins.
 * @param reply The planner's reply.
 * @returns The planned state, the jump to the question, the jump that ends the run, or the stop.
 */
export async function planned(
  ports: CardPorts,
  context: LocalContext,
  reply: z.infer<typeof PlanChecked>,
): Promise<
  Result<
    | z.infer<typeof Planned>
    | Jump<
        'plan' | 'ended' | 'plan-wait',
        | z.infer<typeof Planned>
        | z.infer<typeof Triaged>
        | z.infer<typeof Halt>
        | z.infer<typeof Moved>
        | z.infer<typeof PlanWaiting>
      >,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'plan', Triaged);
  if (!stored.ok) return stored;
  const read = reread('plan', reply, planReply(stored.value.project), stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  const { value: plan, state } = read.value;
  const outside = state.input.trust !== 'team';
  const target = state.input.item.upstreamId;
  if ('ask' in plan) {
    if (outside) return ok(await answeredReadOnly(ports, context, target, plain(plan.ask)));
    return considered(ports, context, await placed(ports, context, state), plan);
  }
  if ('wait' in plan) return waited(ports, context, state, plan, reply);
  if ('move' in plan || 'decline' in plan)
    return movedOrDeclined(ports, context, await placed(ports, context, state), plan, reply);
  if (outside) return ok(await answeredReadOnly(ports, context, target, plan.summary));
  const frozen = freeze(state.input, state.project.configuration);
  const planned = { ...state, plan, frozen };
  const started = await startParts(ports, context, planned);
  return started.ok ? ok(planned) : started;
}

/** The milliseconds of one day. */
const dayMilliseconds = 86_400_000;

/**
 * Follows a planner blocked only by time: a time at most `planWaitDays` days after the run's first wait decision takes the timed wait, which tells nobody and moves no card, then plans again; a time already passed plans again at once, counted as a wait; a later time, or a wait past `planWaitLimit` waits a run, ends the run declined as a decline does, with why.
 * @param ports The ports.
 * @param context The step's context, whose transaction the decline joins.
 * @param state The triaged state.
 * @param plan The planner's wait.
 * @param reply The planner's reply.
 * @returns The jump to the wait, the jump back to the planner, or the jump that ends the run.
 */
async function waited(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  plan: PlanWait,
  reply: z.infer<typeof PlanChecked>,
): Promise<Result<Relocated | Jump<'plan-wait', z.infer<typeof PlanWaiting>>, CallFailure>> {
  const waits = (state.planWaits ?? 0) + 1;
  const now = ports.now();
  const from = state.planWaitFrom ?? now.toISOString();
  const until = Date.parse(plan.until);
  const far = until > Date.parse(from) + planWaitDays * dayMilliseconds;
  if (!far && waits <= planWaitLimit) {
    const counted = { ...state, planWaits: waits, planWaitFrom: from };
    if (until > now.getTime()) return ok(new Jump('plan-wait', { ...counted, until: plan.until }));
    return ok(new Jump('plan', counted));
  }
  const why = far
    ? `Waiting until ${plan.until} would exceed ${planWaitDays} days.`
    : `The run already waited ${planWaitLimit} times for a time to pass.`;
  const decline = `${sentence(plan.wait)} ${why}`;
  return movedOrDeclined(ports, context, state, { decline }, reply);
}

/**
 * After a timed wait for the time the planner named: waits again while that time is still ahead, and then goes back to the planner, telling nobody.
 * @param ports The ports.
 * @param context The step's context.
 * @returns The jump back to the wait or to the planner, or the failure.
 */
export async function replanned(
  ports: CardPorts,
  context: LocalContext,
): Promise<
  Result<
    Jump<'plan' | 'plan-wait', z.infer<typeof Triaged> | z.infer<typeof PlanWaiting>>,
    CallFailure
  >
> {
  const stored = await carried(ports, context, 'plan-wait', PlanWaiting);
  if (!stored.ok) return stored;
  const { until, ...state } = stored.value;
  if (Date.parse(until) > ports.now().getTime()) return ok(new Jump('plan-wait', stored.value));
  return ok(new Jump('plan', state));
}

/** What the planner is told when a person picked an option that needed a typed value and typed none. */
const noValue =
  'The person picked this option but gave no value. Do not ask for it again: look it up, or plan without it.';

/**
 * Reads a person's answer to the planner's question a run asked before Edgar stopped asking: no answer, when a deploy closed the wait, sends the planner back to plan without asking, its last chance before the run ends with what only a person can do; an option that moves the card to a project it can go to moves it there; otherwise the option's label and their words become a decision the planner plans again with, noting when an option that needed a typed value came with none; an id the question did not offer stands as it is.
 * @param ports The ports.
 * @param context The step's context, whose transaction the card's move joins.
 * @param answer The person's answer, or null when a deploy closed the wait.
 * @returns The jump back to the planner, the jump that ends the run, or the failure.
 */
export async function consulted(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof DecideAnswer> | null,
): Promise<Result<Relocated, CallFailure>> {
  const stored = await carried(ports, context, 'plan-ask', Deciding);
  if (!stored.ok) return stored;
  const { question, decisions = [], ...state } = stored.value;
  if (answer === null) {
    await moved(ports, context, state, 'working', 'edgar');
    return ok(new Jump('plan', { ...state, decisions, askLimitReached: true as const }));
  }
  const id = 'answer' in answer ? answer.answer : undefined;
  const option = question.options.find((entry) => entry.optionId === id);
  const label = option?.label ?? id;
  if (label !== undefined) {
    const moving = await placed(ports, context, { ...state, decisions });
    const project = moveNamed(`${id ?? ''} ${label}`, moving.movable);
    if (project !== undefined) return relocated(ports, context, moving, project, plain(label));
  }
  const missing = option?.needs === 'input' && answer.text === undefined ? [noValue] : [];
  const said = [label, answer.text, ...missing].filter((part) => part !== undefined).join('\n\n');
  await moved(ports, context, state, 'working', 'edgar');
  const decision = { question: question.text, answer: said };
  return ok(new Jump('plan', { ...state, decisions: [...decisions, decision] }));
}

/**
 * Reads the analyst's answer into the triaged state; one that does not parse goes back to the analyst once, and a second is a stop.
 * @param ports The ports.
 * @param context The step's context.
 * @param reply The analyst's reply.
 * @returns The triaged state with the analysis, the jump back to the analyst, or the stop.
 */
export async function analyzed(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<z.infer<typeof Triaged> | Jump<'analyze', z.infer<typeof Triaged>>, CallFailure>
> {
  const stored = await carried(ports, context, 'analyze', Triaged);
  if (!stored.ok) return stored;
  const read = reread('analyze', reply, Analysis, stored.value);
  if (!read.ok) return read;
  if (read.value instanceof Jump) return ok(read.value);
  return ok({ ...read.value.state, analysis: read.value.value });
}

/**
 * After triage waited for an earlier run of the project to plan: reads the project's other open cards again, with that run's plan or pull request when it has one now, and goes back to triage with no record of the wait left.
 * @param ports The ports.
 * @param context The step's context, whose transaction the read joins.
 * @returns The jump back to triage with the cards read again, or the failure.
 */
export async function reseen(
  ports: CardPorts,
  context: LocalContext,
): Promise<Result<Jump<'triage', z.infer<typeof Seen>>, CallFailure>> {
  const stored = await carried(ports, context, 'triage-wait', Seen);
  if (!stored.ok) return stored;
  const { holding: _holding, ...rest } = stored.value;
  const others = [...(await ports.others(context))];
  return ok(new Jump('triage', { ...rest, others }));
}
