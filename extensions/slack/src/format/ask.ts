import type { ChatAsk, NoticeCard, NoticePerson } from '@edgar/core';
import { z } from 'zod';
import { noticeLabels, questionText } from './question';
import { shortened, shownName } from './markup';

/** The most answers shown as buttons; a person can always reply in the thread instead. */
const maximumOptions = 5;

/** What a button carries back when pressed: the answer it gives, or the decision it makes. */
export const ButtonValue = z.discriminatedUnion('k', [
  z.strictObject({
    k: z.literal('answer'),
    q: z.string().min(1).max(200),
    o: z.string().min(1).max(200),
  }),
  z.strictObject({
    k: z.literal('approval'),
    a: z.string().min(1).max(200),
    v: z.int().min(0),
    d: z.enum(['approve', 'deny']),
  }),
]);

/**
 * Builds one button.
 * @param index Its place, which keeps its action id unique in the message.
 * @param label What it says.
 * @param value What it carries back.
 * @param style How it looks, when it stands out.
 * @returns The Block Kit button.
 */
function button(
  index: number,
  label: string,
  value: z.input<typeof ButtonValue>,
  style: 'primary' | 'danger' | undefined,
): object {
  return {
    type: 'button',
    action_id: `edgar_${index}`,
    text: { type: 'plain_text', text: shortened(label.trim(), 70) || 'Choose' },
    value: JSON.stringify(value),
    ...(style === undefined ? {} : { style }),
  };
}

/**
 * Builds the buttons of an ask: one per answer, each with its plain label and the recommended one styled to stand out, or Approve and Deny.
 * @param ask What is asked.
 * @returns The buttons.
 */
export function buttons(ask: ChatAsk): object[] {
  if (ask.kind === 'approval') {
    const value = { k: 'approval', a: ask.approvalId, v: ask.version } as const;
    return [
      button(0, 'Approve', { ...value, d: 'approve' }, 'primary'),
      button(1, 'Deny', { ...value, d: 'deny' }, 'danger'),
    ];
  }
  return ask.options.slice(0, maximumOptions).map((option, index) => {
    const value = { k: 'answer', q: ask.questionId, o: option.id } as const;
    return button(
      index,
      option.label,
      value,
      option.id === ask.recommended ? 'primary' : undefined,
    );
  });
}

/**
 * Writes an ask's text in the first version's shape: the card, then one line that it requires a human, tagging who it is for, and the question.
 * @param card The card it is about.
 * @param brief The question in one sentence, if the ask has one.
 * @param question The full question, shown only when there is no brief.
 * @param people Who can act, each with their Slack user id when Slack knows them.
 * @returns The text, also the fallback of the blocks.
 */
export function askText(
  card: NoticeCard,
  brief: string | undefined,
  question: string,
  people: readonly (readonly [NoticePerson, string | undefined])[],
): string {
  const names = people.map(([person, id]) =>
    id === undefined ? `*${shownName(person)}*` : `<@${id}>`,
  );
  const label = noticeLabels.question;
  return questionText(
    card,
    brief,
    question,
    names.length === 0 ? label : `${label} (${names.join(', ')})`,
  );
}

/**
 * Lays out an ask: its text, then its buttons.
 * @param text The ask's text, already escaped.
 * @param ask What is asked.
 * @returns The Block Kit blocks.
 */
export function askBlocks(text: string, ask: ChatAsk): object[] {
  return [
    { type: 'section', text: { type: 'mrkdwn', text: shortened(text, 2900) } },
    { type: 'actions', block_id: 'edgar_ask', elements: buttons(ask) },
  ];
}
