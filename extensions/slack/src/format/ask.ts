import type { ChatAsk, NoticeCard, NoticePerson } from '@edgar/core';
import { z } from 'zod';
import { questionText } from './question';
import { escaped, shortened, shownName } from './markup';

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
 * Builds the buttons of an ask: one per answer with the recommended one marked, or Approve and Deny.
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
    const recommended = option.id === ask.recommended;
    const label = recommended ? `${option.label} (recommended)` : option.label;
    const value = { k: 'answer', q: ask.questionId, o: option.id } as const;
    return button(index, label, value, recommended ? 'primary' : undefined);
  });
}

/**
 * Writes an ask's text: who it is for, then the card and what a person must decide.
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
  const head = names.length === 0 ? '' : `For ${names.join(', ')}:\n`;
  return `${head}${questionText(card, brief, question)}`;
}

/**
 * Lays out an ask: its text, its buttons, and for a question a line saying any other answer goes in the thread.
 * @param text The ask's text, already escaped.
 * @param ask What is asked.
 * @returns The Block Kit blocks.
 */
export function askBlocks(text: string, ask: ChatAsk): object[] {
  const other = escaped('Something else? Reply in this thread.');
  return [
    { type: 'section', text: { type: 'mrkdwn', text: shortened(text, 2900) } },
    { type: 'actions', block_id: 'edgar_ask', elements: buttons(ask) },
    ...(ask.kind === 'question'
      ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: other }] }]
      : []),
  ];
}
