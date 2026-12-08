import {
  answerWhere,
  endedSaid,
  type NoticeCard,
  type NoticePerson,
  type QuestionUpdate,
} from '@edgar/core';
import { escaped, fromSource, link, shortened, shownName } from './markup';

/** The longest stretch of text shown for a notice queued before briefs existed, cut at a word. */
const longestProse = 1000;

/** A fenced block, such as the end of a failed check's output, which a channel never shows. */
const fence = /```[\s\S]*?(```|$)/g;

/** The recommended answer a question's full text names, which a channel never shows. */
const recommendation = /I recommend: [^.]*\./g;

/**
 * What a channel says a person must decide: the notice's one sentence brief, or for a notice queued before briefs existed, its full text with every log, the recommended answer and the answer line taken out, folded onto one line and cut at a word.
 * @param brief The brief, if the notice has one.
 * @param text The notice's full text.
 * @returns The shown words, escaped.
 */
function decided(brief: string | undefined, text: string): string {
  if (brief !== undefined && brief.trim() !== '') return escaped(brief.trim());
  const flat = text
    .replace(fence, ' ')
    .replace(recommendation, ' ')
    .replaceAll(answerWhere, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return escaped(shortened(flat, longestProse));
}

/**
 * Writes a card's headline: its short key linked, then its title, which is plain text, and where it came from in plain words, linked to the finding when there is one; a card with no short key shows its title alone, linked to the card only when nothing else can carry a link.
 * @param card The card.
 * @returns The headline.
 */
function headline(card: NoticeCard): string {
  const name = card.title.trim();
  const source = card.source?.trim().toLowerCase() ?? '';
  const named = source === '' || name.toLowerCase().endsWith(`(${source})`);
  const where = card.finding ?? (card.id === undefined ? card.url : undefined);
  const from = named ? '' : fromSource(source, where);
  if (card.id === undefined) return named ? link(where, escaped(name)) : `${escaped(name)}${from}`;
  return `${link(card.url, escaped(card.id))} - ${escaped(name)}${from}`;
}

/** How a message names what it is, in the words the first version used: a question a person is asked and a card only a person can resolve say they require a human, and an ending says how the run ended. */
export const noticeLabels = {
  question: 'Requires a human',
  declined: 'Requires a human',
  finished: 'Done',
  stopped: 'Stopped',
  cancelled: 'Cancelled',
} as const satisfies Record<string, string>;

/** What a message is, as `noticeLabels` names it. */
type NoticeLabel = (typeof noticeLabels)[keyof typeof noticeLabels];

/**
 * Writes a card's message, the one shape a question, a decline and an ending share: the card's headline, then what it is and its one sentence.
 * @param card The card the notice is about.
 * @param brief The one sentence brief, if the notice has one.
 * @param text The notice's full text, shown only when it has no brief.
 * @param label What the message is, with who an ask is for in brackets; a question when not said.
 * @returns The message text.
 */
export function questionText(
  card: NoticeCard,
  brief: string | undefined,
  text: string,
  label: NoticeLabel | `${NoticeLabel} (${string})` = noticeLabels.question,
): string {
  return `${headline(card)}\n${label}: ${decided(brief, text)}`;
}

/**
 * Names a person in a thread: a mention when Slack knows them, so they are told, else their name, never their address.
 * @param person The person.
 * @param mention Their Slack user id, when Slack knows them.
 * @returns The mention or the name.
 */
function tagged(person: NoticePerson, mention: string | undefined): string {
  return mention === undefined ? shownName(person) : `<@${mention}>`;
}

/**
 * Writes what became of a question, said in its thread in the words earlier versions used.
 * @param update What became of it.
 * @param mention The Slack user id of whoever answered before, for a question asked again, when Slack knows them.
 * @returns The reply text, or undefined for a question asked again of nobody.
 */
export function updateText(
  update: QuestionUpdate,
  mention: string | undefined,
): string | undefined {
  switch (update.kind) {
    case 'asked_again': {
      const who = update.by === undefined ? mention && `<@${mention}>` : tagged(update.by, mention);
      return who === undefined
        ? undefined
        : `Requires a human again (${who}): ${decided(update.brief, update.question)}`;
    }
    case 'answered':
      return update.answer === undefined
        ? `Answered by ${shownName(update.by)}. Picking it back up.`
        : `Answered by ${shownName(update.by)}: ${escaped(update.answer)}. Picking it back up.`;
    case 'taken':
      return `This has been taken by ${shownName(update.by)}.`;
    case 'ended':
      return update.brief === undefined && update.said === undefined
        ? endedSaid[update.outcome]
        : decided(update.brief, update.said ?? '');
    default:
      update satisfies never;
      throw new Error('unreachable');
  }
}
