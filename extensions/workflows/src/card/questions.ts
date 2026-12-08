import { operationId, type NoticePull } from '@edgar/core';
import type { LocalContext } from '@edgar/engine';
import { z } from 'zod';
import {
  decidedComment,
  questionComment,
  questionNotice,
  recommended,
  type Asking,
  type NoticeItem,
} from '../shared/messages';
import type { AskedQuestion, CardPorts, QuestionOption } from '../shared/ports';
import { ApproveOption, AskOption, HeldOption, ParkOption, Slotted } from '../shared/state';
import { moved, speaks } from './tracker';

/** How each answer a person may give reads, keyed by the value its wait parses. */
export const answerLabels = {
  one_more_round: 'One more round',
  ship: 'Open the pull request',
  close: 'Close it in the scanner',
  work: 'Work on it',
  go: 'Go on',
  stop: 'Stop',
  mark_ready: 'Checked, mark it ready',
  close_pull: 'Close the pull request',
} satisfies Record<
  | z.infer<typeof ParkOption>
  | z.infer<typeof AskOption>
  | z.infer<typeof ApproveOption>
  | z.infer<typeof HeldOption>,
  string
>;

/** A question point of a wait: the wait, its text, the one sentence a chat channel shows, its answers, the answer Edgar recommends, which the text also says, the comment it is posted as when the wait words its own, and Edgar's decision, or the person's consent to be asked. */
type Question = {
  readonly waitStep: z.infer<typeof Slotted>['asked'][number];
  readonly prompt: string;
  readonly brief: string;
  readonly options: readonly QuestionOption[];
  readonly recommendation?: keyof typeof answerLabels;
  readonly comment?: string;
} & (Decided | Consented);

/**
 * Says Edgar's recommended answer in a question, and keeps it beside the question, so the web app marks it; the brief a chat channel shows stays as it was.
 * @param question The question and its brief.
 * @param recommendation The answer Edgar recommends.
 * @returns The question that says the recommendation, its brief, and the recommendation.
 */
export function advised(
  question: Asking,
  recommendation: keyof typeof answerLabels,
): Required<Pick<Question, 'prompt' | 'brief' | 'recommendation'>> {
  const prompt = recommended(question.prompt, answerLabels[recommendation]);
  return { prompt, brief: question.brief, recommendation };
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

/** Why Edgar took an option itself, in one sentence a person reads on the card. */
export interface Decided {
  readonly decision: { readonly optionId: string; readonly because: string };
}

/** The only questions that still go to a person, each because a person chose to be asked: the review level a pull request's author picked in Settings, and an approval a project's own settings put before a stage or a protected path. Edgar never asks about its own pull request: what is open before merge is named in its body. */
export interface Consented {
  readonly consented: 'review-level' | 'stage-approval';
}

/**
 * Settles a question point: Edgar takes the option it decided and the wait reads it the moment it starts, the card hears what it chose and why, and nobody is asked; only a question a person chose to be asked, by their review level or a stage approval their project set, is recorded, posted on the card and sent as a notice, one asked by a pull request's author's review level for that author alone. The comment and the decision are keyed on the run, the wait and the count, so each lands once. A part of a change across repositories speaks on the shared card only to ask a person, naming its repository; its own decisions stay off the card.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param item The card the question or the decision goes on.
 * @param question The wait it is for, its text, its options, how many questions that wait had with this one, or for a question a person is asked the key that names it, the run's open pull requests a notice lists, the wait's own comment, if it words one, the repository of the part of a change that asks, and Edgar's decision, or the person's consent to be asked.
 * @returns Nothing.
 */
export async function raise(
  ports: Pick<CardPorts, 'ask' | 'decide' | 'owe' | 'notify' | 'now'>,
  context: LocalContext,
  item: NoticeItem,
  question: AskedQuestion & {
    readonly brief: string;
    readonly pulls?: readonly NoticePull[];
    readonly comment?: string;
    readonly part?: string;
  } & ((Decided & { readonly count: number }) | (Consented & { readonly count: number | string })),
): Promise<void> {
  if ('decision' in question) return decided(ports, context, item, question);
  const { count, pulls, brief, comment, part } = question;
  const asked: AskedQuestion = {
    waitStep: question.waitStep,
    prompt: question.prompt,
    options: question.options,
    ...(question.recommendation === undefined ? {} : { recommendation: question.recommendation }),
  };
  await ports.ask(context, asked);
  await ports.owe(
    context,
    {
      operationId: operationId(`${context.runId}:question:${asked.waitStep}`, count),
      target: item.upstreamId,
      slot: `comment:question:${context.runId}:${asked.waitStep}:${count}`,
      desired: partAsks(part, comment ?? questionComment(asked.prompt, asked.options)),
      queuedAt: ports.now(),
    },
    'source',
  );
  const personal = 'consented' in question && question.consented === 'review-level';
  const shown = { prompt: asked.prompt, brief, personal };
  const { notice, key } = questionNotice(item, asked.waitStep, count, shown, pulls);
  await ports.notify(context, notice, key);
}

/**
 * Names the repository a part of a change asks about at the top of its question, so a person reading the shared card knows which pull request it is for.
 * @param part The repository of the part that asks, or undefined for the run that speaks for the card.
 * @param text The question's comment.
 * @returns The comment.
 */
function partAsks(part: string | undefined, text: string): string {
  return part === undefined
    ? text
    : `This question is about the ${part} part of this change.\n\n${text}`;
}

/**
 * Takes Edgar's decision at a question point: the wait's answer is kept for the wait, and the card hears the option and why, once per wait and count, unless a part of a change decided, which keeps its decisions off the shared card; no question is recorded and no notice asks anyone.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param item The card the decision goes on.
 * @param question The wait, its options, the count and the decision.
 * @returns Nothing.
 */
async function decided(
  ports: Pick<CardPorts, 'decide' | 'owe' | 'now'>,
  context: LocalContext,
  item: NoticeItem,
  question: Pick<AskedQuestion, 'waitStep' | 'options'> & {
    readonly count: number;
    readonly part?: string;
  } & Decided,
): Promise<void> {
  const { waitStep, options, count, decision } = question;
  const label = options.find((option) => option.optionId === decision.optionId)?.label;
  if (label === undefined)
    throw new Error(`the decision ${decision.optionId} is not an option of ${waitStep}`);
  await ports.decide(context, { waitStep, optionId: decision.optionId, count });
  if (question.part !== undefined) return;
  await ports.owe(
    context,
    {
      operationId: operationId(`${context.runId}:decided:${waitStep}`, count),
      target: item.upstreamId,
      slot: `comment:decided:${context.runId}:${waitStep}:${count}`,
      desired: decidedComment(label, decision.because),
      queuedAt: ports.now(),
    },
    'source',
  );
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
 * Settles one of card.to-pr's question points, by Edgar's decision or, for a person who chose to be asked, by asking them, and counts it in the state; only a question asked moves the card to waiting, handed to the person who asked for the run, and a part of a change asks naming its repository and moves nothing.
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
  const part = speaks(state) ? {} : { part: state.project.repository };
  await raise(ports, context, state.input.item, { ...question, count, ...part });
  if ('consented' in question) await moved(ports, context, state, 'waiting', 'requester');
  return { ...state, asked };
}
