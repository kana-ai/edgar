import {
  answerWhere,
  type NoticeCard,
  type NoticeContext,
  type NoticePerson,
  type QuestionUpdate,
} from '@edgar/core';
import { escaped, link, pullName, shortened, shownName } from './markup';

/** The longest stretch of prose shown before it is cut at a word: well past the longest question a workflow builds, which already shortens the model's own text, so a question keeps its question mark and where to answer, and only a runaway one is cut. */
const longestProse = 1000;

/** A fenced block in a question, such as the end of a failed check's output. */
const fence = /```[^\n]*\n([\s\S]*?)\n?```/g;

/** How a log shows in Slack: at most two blocks, each its last lines, each line cut, so no block outgrows a glance and every fence stays closed. */
const shownBlocks = 2;
const shownLines = 8;
const longestLine = 120;

const endings = {
  closed: 'No longer needed. Now closed.',
  cancelled: 'No longer needed. Now cancelled.',
  duplicate: 'No longer needed. Now closed as duplicate.',
  deleted: 'No longer needed. The card was deleted.',
  failed: 'I stopped: the run hit a problem I could not get past.',
  timed_out: 'I stopped: the run ran out of time.',
} as const satisfies Record<Extract<QuestionUpdate, { readonly kind: 'ended' }>['outcome'], string>;

/**
 * Folds prose onto one line per paragraph, cut at a word past its limit and escaped; a stray fence mark is dropped so it never opens a block.
 * @param text The prose.
 * @returns The shown prose, empty when there is none.
 */
function prose(text: string): string {
  const paragraphs = text
    .replaceAll('```', '')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph !== '');
  return escaped(shortened(paragraphs.join('\n'), longestProse));
}

/**
 * Shows a log as one closed code block: its last lines, each long line cut, with `…` first when earlier lines were dropped.
 * @param text The log.
 * @returns The block.
 */
function codeBlock(text: string): string {
  const lines = text.replace(/\s+$/, '').split('\n');
  const kept = lines.slice(-shownLines).map((line) => shortened(line, longestLine));
  const shown = lines.length > shownLines ? ['…', ...kept] : kept;
  return `\`\`\`\n${escaped(shown.join('\n'))}\n\`\`\``;
}

/**
 * Links where a shown question says to answer to the run's page.
 * @param shown The shown question.
 * @param run The run's page, if known.
 * @returns The question with its answer line linked, or as it was when the page is unknown.
 */
function answerLinked(shown: string, run: string | undefined): string {
  if (run === undefined) return shown;
  const linked = `Reply on the card, or ${link(run, "answer in EDGAR's web app")}.`;
  return shown.replaceAll(escaped(answerWhere), linked);
}

/**
 * A question as it is shown: its prose cut at a word and escaped, each log in it, at most two, as a closed code block of its last lines, and where to answer linked to the run's page when it is known.
 * @param question The question.
 * @param run The run's page, if known.
 * @returns The shown question.
 */
function asked(question: string, run: string | undefined): string {
  const parts: string[] = [];
  let from = 0;
  let blocks = 0;
  for (const match of question.matchAll(fence)) {
    parts.push(prose(question.slice(from, match.index)));
    if (blocks < shownBlocks) parts.push(codeBlock(match[1] ?? ''));
    blocks += 1;
    from = match.index + match[0].length;
  }
  parts.push(prose(question.slice(from)));
  return answerLinked(parts.filter((part) => part !== '').join('\n'), run);
}

/**
 * Writes a card's headline: its short key linked, then its title and source; a card with no short key links its title instead, so no tracker id such as a UUID is ever shown.
 * @param card The card.
 * @returns The headline.
 */
function headline(card: NoticeCard): string {
  const name = card.title.trim();
  const source = card.source?.trim().toLowerCase() ?? '';
  const named = source === '' || name.toLowerCase().endsWith(`(${source})`);
  const from = named ? '' : ` (${escaped(source)})`;
  const head =
    card.id === undefined
      ? link(card.url, escaped(name))
      : `${link(card.url, escaped(card.id))} - ${escaped(name)}`;
  return `${head}${from}`;
}

/**
 * Writes the question put to the channel: the card's headline, what a person must answer, then each open pull request of the run.
 * @param card The card the question is about.
 * @param question The question, in one sentence.
 * @param context The run's page and open pull requests, when known.
 * @returns The message text.
 */
export function questionText(card: NoticeCard, question: string, context?: NoticeContext): string {
  const pulls = (context?.pulls ?? []).map((pull) => `\n• ${pullName(pull)}`).join('');
  return `${headline(card)}\n*Requires a human:* ${asked(question, context?.run)}${pulls}`;
}

/**
 * Writes the note for a card only a person can resolve: the card's headline, a bold line saying a person must act, then the reason as a quote, so a long reason reads apart from the card.
 * @param card The card.
 * @param reason What the person must do.
 * @returns The message text.
 */
export function declinedText(card: NoticeCard, reason: string): string {
  const quoted = prose(reason)
    .split('\n')
    .map((line) => `>${line}`)
    .join('\n');
  return `${headline(card)}\n*Needs a person, not code.*\n${quoted}`;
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
 * Names a run's page link, when the run has a page and its ending named the link.
 * @param run The run's page, if known.
 * @param name The link's name, if any.
 * @returns The link on a line of its own, or nothing.
 */
function runLink(run: string | undefined, name: string | undefined): string {
  return run === undefined || name === undefined ? '' : `\n${link(run, escaped(name))}`;
}

/**
 * Writes how a run that never opened a thread ended: its card, the sentence its card comment says, and its run page by name.
 * @param card The run's card.
 * @param text What the card comment says.
 * @param run The run's page, if known.
 * @param name The run page link's name, if any.
 * @returns The message text.
 */
export function endedText(card: NoticeCard, text: string, run?: string, name?: string): string {
  return `${headline(card)}\n${prose(text)}${runLink(run, name)}`;
}

/**
 * Writes what became of a question, said in its thread.
 * @param update What became of it.
 * @param mention The Slack user id of the person the update names, when Slack knows them: whoever answered before for a question asked again, else whoever answered or took it.
 * @param run The run's page, if known, which a question asked again links where to answer to, and an ending links by the name it gave.
 * @returns The reply text, or undefined for a question asked again of nobody; a person Slack does not know is named in plain text.
 */
export function updateText(
  update: QuestionUpdate,
  mention: string | undefined,
  run?: string,
): string | undefined {
  switch (update.kind) {
    case 'asked_again': {
      const who = update.by === undefined ? mention && `<@${mention}>` : tagged(update.by, mention);
      return who === undefined
        ? undefined
        : `*Requires a human again* (${who}): ${asked(update.question, run)}`;
    }
    case 'answered':
      return update.answer === undefined
        ? `It was taken by ${tagged(update.by, mention)}.`
        : `It was taken by ${tagged(update.by, mention)}: ${escaped(update.answer)}`;
    case 'taken':
      return `It was taken by ${tagged(update.by, mention)}.`;
    case 'ended':
      return `${update.said === undefined ? endings[update.outcome] : prose(update.said)}${runLink(run, update.link)}`;
    case 'moved_on':
      return 'The card was moved on. Picking it back up.';
    default:
      update satisfies never;
      throw new Error('unreachable');
  }
}
