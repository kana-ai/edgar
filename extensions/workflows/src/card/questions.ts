import { operationId, type NoticePull } from '@edgar/core';
import type { LocalContext } from '@edgar/engine';
import { z } from 'zod';
import {
  questionComment,
  questionNotice,
  recommended,
  type Asking,
  type NoticeItem,
} from '../shared/messages';
import type { AskedQuestion, CardPorts, QuestionOption } from '../shared/ports';
import { ApproveOption, AskOption, ParkOption, Slotted } from '../shared/state';
import { moved } from './tracker';

/** How each answer a person may give reads, keyed by the value its wait parses. */
export const answerLabels = {
  one_more_round: 'One more round',
  ship: 'Open the pull request',
  close: 'Close it in the scanner',
  work: 'Work on it',
  go: 'Go on',
  stop: 'Stop',
} satisfies Record<
  z.infer<typeof ParkOption> | z.infer<typeof AskOption> | z.infer<typeof ApproveOption>,
  string
>;

/** The question a person wait shows: the wait, its text, the one sentence a chat channel shows, its answers, the answer Edgar recommends, which the text also says, and the comment it is posted as when the wait words its own. */
interface Question {
  readonly waitStep: z.infer<typeof Slotted>['asked'][number];
  readonly prompt: string;
  readonly brief: string;
  readonly options: readonly QuestionOption[];
  readonly recommendation?: keyof typeof answerLabels;
  readonly comment?: string;
}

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

/**
 * Asks a person before a wait: records the question the wait shows, owes it on the card it came from, on its feed's own mount, as a comment that lists its answers and says how a reply answers it, or as the wait's own comment when it words one, keyed on the run, the wait and the count so each question is posted once, and queues its Slack notice, all landing with the step's commit; the first question for a wait is posted, a repeat goes into its thread.
 * @param ports The ports.
 * @param context The step's context, whose transaction the writes join.
 * @param item The card the question goes on.
 * @param question The wait it is for, its text, its options, how many questions that wait asked with this one, the run's open pull requests the notice lists, and the wait's own comment, if it words one.
 * @returns Nothing.
 */
export async function raise(
  ports: Pick<CardPorts, 'ask' | 'owe' | 'notify' | 'now'>,
  context: LocalContext,
  item: NoticeItem,
  question: AskedQuestion & {
    readonly brief: string;
    readonly count: number;
    readonly pulls?: readonly NoticePull[];
    readonly comment?: string;
  },
): Promise<void> {
  const { count, pulls, brief, comment, ...asked } = question;
  await ports.ask(context, asked);
  await ports.owe(
    context,
    {
      operationId: operationId(`${context.runId}:question:${asked.waitStep}`, count),
      target: item.upstreamId,
      slot: `comment:question:${context.runId}:${asked.waitStep}:${count}`,
      desired: comment ?? questionComment(asked.prompt, asked.options),
      queuedAt: ports.now(),
    },
    'source',
  );
  const shown = { prompt: asked.prompt, brief };
  const { notice, key } = questionNotice(item, asked.waitStep, count, shown, pulls);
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
