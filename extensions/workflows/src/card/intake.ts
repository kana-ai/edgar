import {
  answerWhere,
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
import {
  declinedText,
  decisionQuestion,
  plain,
  questionComment,
  settledText,
} from '../shared/messages';
import { freeze, type PlanAsk } from './plan';
import { partPlanned, planReply, startParts } from './parts';
import type { CardPorts } from '../shared/ports';
import {
  Analysis,
  Deciding,
  type DecideAnswer,
  type Halt,
  Planned,
  Seen,
  Triaged,
  type RunInput,
} from '../shared/state';
import { seenWrite } from '../verdicts/triage';
import { cardsOf, commentSlot, halted, moved } from './tracker';
import { raise } from './questions';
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
        partPlanned({ input, project: project.value, others: [], movable: [] }, input.part),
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
  const movable = input.moved === undefined ? [...(await ports.movable(context))] : [];
  return ok({ input, project: project.value, others, movable });
}

/**
 * Ends the run on a planner's decline: cancelled as declined, or, when a person decided before this plan, as their decision, which the run page never reads as declined.
 * @param ports The ports.
 * @param context The step's context, whose transaction the comment joins.
 * @param state The triaged state.
 * @param reason The planner's reason.
 * @returns The jump that ends the run.
 */
async function declined(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  reason: string,
): Promise<Jump<'ended', z.infer<typeof Halt>>> {
  if (!(state.decisions ?? []).some((decision) => decision.by === undefined)) {
    const found = problem(errors, 'error_flow_declined', { step: 'plan', reason });
    return halted(ports, context, state, declinedText('plan', reason), found);
  }
  const found = problem(errors, 'error_flow_decided', { reason });
  return halted(ports, context, state, settledText(reason), found);
}

/**
 * Asks a person the planner's question, as every card question is asked: on the run page, in the chat notice, and on the card where its feed takes comments; the card moves to waiting.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The triaged state.
 * @param asked The planner's question and options.
 * @returns The jump to the wait.
 */
async function asking(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  asked: PlanAsk,
): Promise<Jump<'plan-ask', z.infer<typeof Deciding>>> {
  const { prompt, brief } = decisionQuestion(asked.ask);
  const options = asked.options.map(({ id, label }) => ({ optionId: id, label }));
  const shown = options.map(({ optionId, label }) => ({ optionId, label: plain(label) }));
  const kept = asked.options.map(({ id, label, needs }) => ({
    optionId: id,
    label,
    ...(needs === undefined ? {} : { needs }),
  }));
  const count = (state.decisions?.length ?? 0) + 1;
  const comment = questionComment(`${plain(asked.ask)} ${answerWhere}`, shown);
  await raise(ports, context, state.input.item, {
    waitStep: 'plan-ask',
    prompt,
    brief,
    options,
    count,
    comment,
  });
  await moved(ports, context, state, 'waiting');
  return new Jump('plan-ask', { ...state, question: { text: asked.ask, options: kept } });
}

/** The most times one run takes its planner's own recommendation without asking anyone; the next question goes to a person. */
const ownDecisionLimit = 2;

/** How many of the planner's questions people answer in a run before the next goes back to the planner once to decide itself. */
const personQuestionLimit = 2;

/**
 * Settles a team card's planner question the way a senior engineer would: an option that needs a person to type a value goes back to the planner once to look it up or plan without it; once people answered `personQuestionLimit` questions, the next goes back to the planner once to decide itself; a recommended option that needs nothing from a person is taken and kept as Edgar's own decision, at most `ownDecisionLimit` times a run; anything else is asked.
 * @param ports The ports.
 * @param context The step's context, whose transaction the question joins.
 * @param state The triaged state.
 * @param asked The planner's question, options and recommendation.
 * @returns The jump back to the planner, or to the wait.
 */
async function considered(
  ports: CardPorts,
  context: LocalContext,
  state: z.infer<typeof Triaged>,
  asked: PlanAsk,
): Promise<Jump<'plan', z.infer<typeof Triaged>> | Jump<'plan-ask', z.infer<typeof Deciding>>> {
  const typed = asked.options.some((option) => option.needs === 'input');
  if (typed && state.typedValueRefused === undefined)
    return new Jump('plan', { ...state, typedValueRefused: true });
  const decisions = state.decisions ?? [];
  const answered = decisions.filter((decision) => decision.by === undefined).length;
  if (answered >= personQuestionLimit && state.askLimitReached === undefined)
    return new Jump('plan', { ...state, askLimitReached: true });
  const own = decisions.length - answered;
  const pick = asked.options.find((option) => option.id === asked.recommended);
  if (pick?.needs !== 'nothing' || own >= ownDecisionLimit)
    return asking(ports, context, state, asked);
  const decision = { question: asked.ask, answer: pick.label, by: 'edgar' } as const;
  return new Jump('plan', { ...state, decisions: [...decisions, decision] });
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
 * Saves the plan and freezes the input and non-secret configuration; an outside author's card gets the plan, or the planner's question, as a read-only answer and the run ends declined there, before any person is asked; a planner's question on a team card is settled as a senior engineer would, by Edgar's own recommendation when it needs nothing from a person, and waits for a person's decision otherwise; a planner that declines tells the card why and ends the run, and a reply that does not match goes back to the planner once.
 * @param ports The ports.
 * @param context The step's context, whose transaction the answer joins.
 * @param reply The planner's reply.
 * @returns The planned state, the jump to the question, the jump that ends the run, or the stop.
 */
export async function planned(
  ports: CardPorts,
  context: LocalContext,
  reply: Reply,
): Promise<
  Result<
    | z.infer<typeof Planned>
    | Jump<
        'plan' | 'plan-ask' | 'ended',
        | z.infer<typeof Planned>
        | z.infer<typeof Triaged>
        | z.infer<typeof Deciding>
        | z.infer<typeof Halt>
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
    return ok(await considered(ports, context, state, plan));
  }
  if ('decline' in plan) return ok(await declined(ports, context, state, plan.decline));
  if (outside) return ok(await answeredReadOnly(ports, context, target, plan.summary));
  const frozen = freeze(state.input, state.project.configuration);
  const planned = { ...state, plan, frozen };
  const started = await startParts(ports, context, planned);
  return started.ok ? ok(planned) : started;
}

/** What the planner is told when a person picked an option that needed a typed value and typed none. */
const noValue =
  'The person picked this option but gave no value. Do not ask for it again: look it up, or plan without it.';

/**
 * Reads a person's answer to the planner's question: the option's label and their words become a decision the planner plans again with, noting when an option that needed a typed value came with none; an id the question did not offer stands as it is.
 * @param ports The ports.
 * @param context The step's context, whose transaction the card's move joins.
 * @param answer The person's answer.
 * @returns The jump back to the planner, or the failure.
 */
export async function consulted(
  ports: CardPorts,
  context: LocalContext,
  answer: z.infer<typeof DecideAnswer>,
): Promise<Result<Jump<'plan', z.infer<typeof Triaged>>, CallFailure>> {
  const stored = await carried(ports, context, 'plan-ask', Deciding);
  if (!stored.ok) return stored;
  const { question, decisions = [], ...state } = stored.value;
  const id = 'answer' in answer ? answer.answer : undefined;
  const option = question.options.find((entry) => entry.optionId === id);
  const label = option?.label ?? id;
  const missing = option?.needs === 'input' && answer.text === undefined ? [noValue] : [];
  const said = [label, answer.text, ...missing].filter((part) => part !== undefined).join('\n\n');
  await moved(ports, context, state, 'working');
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
