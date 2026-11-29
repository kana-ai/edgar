import type { NoticeCard, QuestionUpdate } from '@edgar/core';
import { escaped, link, shortened, shownName } from './markup';

/** The longest question shown before it is cut at a word: well past the longest question a workflow builds, which already shortens the model's own text, so a question keeps its question mark and where to answer, and only a runaway one is cut. */
const longestQuestion = 1000;

const endings = {
  closed: 'No longer needed. Now closed.',
  cancelled: 'No longer needed. Now cancelled.',
  duplicate: 'No longer needed. Now closed as duplicate.',
  deleted: 'No longer needed. The card was deleted.',
} as const satisfies Record<Extract<QuestionUpdate, { readonly kind: 'ended' }>['outcome'], string>;

/**
 * A question as it is shown: trimmed, cut at a word past 1000 characters, escaped.
 * @param question The question.
 * @returns The shown question.
 */
function asked(question: string): string {
  return escaped(shortened(question.trim(), longestQuestion));
}

/**
 * Writes the question put to the channel: the card linked with its title and source, then what a person must answer.
 * @param card The card the question is about.
 * @param question The question, in one sentence.
 * @returns The message text.
 */
export function questionText(card: NoticeCard, question: string): string {
  const name = card.title.trim();
  const source = card.source?.trim().toLowerCase() ?? '';
  const named = source === '' || name.toLowerCase().endsWith(`(${source})`);
  const from = named ? '' : ` (${escaped(source)})`;
  const id = link(card.url, escaped(card.id));
  return `${id} - ${escaped(name)}${from}\nRequires a human: ${asked(question)}`;
}

/**
 * Writes the note for a card only a person can resolve: the card as a question shows it, then what the person must do.
 * @param card The card.
 * @param reason What the person must do.
 * @returns The message text.
 */
export function declinedText(card: NoticeCard, reason: string): string {
  const [head = ''] = questionText(card, '').split('\n');
  return `${head}\nNeeds a person, not code: ${escaped(reason.trim())}`;
}

/**
 * Writes what became of a question, said in its thread.
 * @param update What became of it.
 * @param mention The Slack user id of whoever answered before, for a question asked again.
 * @returns The reply text, or undefined for a question asked again of nobody Slack knows.
 */
export function updateText(
  update: QuestionUpdate,
  mention: string | undefined,
): string | undefined {
  switch (update.kind) {
    case 'asked_again':
      return mention === undefined
        ? undefined
        : `Requires a human again (<@${mention}>): ${asked(update.question)}`;
    case 'answered':
      return `Answered by ${shownName(update.by)}. Picking it back up.`;
    case 'taken':
      return `This has been taken by ${shownName(update.by)}.`;
    case 'ended':
      return endings[update.outcome];
    case 'moved_on':
      return 'The card was moved on. Picking it back up.';
    default:
      update satisfies never;
      throw new Error('unreachable');
  }
}
