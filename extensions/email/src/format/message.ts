import type {
  HealthState,
  Notice,
  NoticeCard,
  NoticePerson,
  NoticePull,
  QuestionUpdate,
} from '@edgar/core';
import { rendered, webLink, type Mail, type MailLink } from './html';

/** What a mail says before its links: its subject and its paragraphs. */
interface Content {
  readonly subject: string;
  readonly paragraphs: readonly string[];
}

const endings = {
  closed: 'No longer needed. Now closed.',
  cancelled: 'No longer needed. Now cancelled.',
  duplicate: 'No longer needed. Now closed as duplicate.',
  deleted: 'No longer needed. The card was deleted.',
  failed: 'Stopped: the run hit a problem it could not get past.',
  timed_out: 'Stopped: the run ran out of time.',
} as const satisfies Record<Extract<QuestionUpdate, { readonly kind: 'ended' }>['outcome'], string>;

const healthWords = {
  started: 'Worker started',
  stopped: 'Worker stopped',
  unhealthy: 'Unhealthy',
  paused: 'Feed paused',
  budget: 'Run out of budget',
  daily: 'Daily summary',
} as const satisfies Record<HealthState, string>;

/**
 * Names a card by its short key and title, or its title alone.
 * @param card The card, if any.
 * @returns The name, empty when there is no card.
 */
function cardName(card: NoticeCard | undefined): string {
  if (card === undefined) return '';
  const id = card.id?.trim() ?? '';
  return id === '' ? card.title.trim() : `${id} - ${card.title.trim()}`;
}

/**
 * Names a person by name, never by address: an address keeps only the part before the `@`.
 * @param person The person.
 * @returns Their name, or `somebody`.
 */
function personName(person: NoticePerson): string {
  const local = person.name.trim().split('@')[0]?.trim() ?? '';
  return local === '' ? 'somebody' : local;
}

/**
 * Says what became of a question.
 * @param update What became of it.
 * @returns The sentence.
 */
function updateLine(update: QuestionUpdate): string {
  switch (update.kind) {
    case 'asked_again':
      return `Asked again: ${update.question}`;
    case 'answered':
      return update.answer === undefined
        ? `It was taken by ${personName(update.by)}.`
        : `It was taken by ${personName(update.by)}: ${update.answer}`;
    case 'taken':
      return `It was taken by ${personName(update.by)}.`;
    case 'ended':
      return update.said ?? endings[update.outcome];
    case 'moved_on':
      return 'The card was moved on. Picking it back up.';
    default:
      update satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Picks a mail's subject and paragraphs for each kind of notice; a ready pull request or a done review says on whose behalf, by name.
 * @param notice The notice.
 * @returns The subject and paragraphs.
 */
function contentOf(notice: Notice): Content {
  switch (notice.kind) {
    case 'pulls_ready':
    case 'review_done': {
      const head = notice.kind === 'pulls_ready' ? 'Ready for review' : 'Review done';
      const name = cardName(notice.card);
      const asker = notice.behalf === undefined ? 'somebody' : personName(notice.behalf);
      const behalf = asker === 'somebody' ? '' : `On behalf of ${asker}.`;
      const paragraphs = [name, behalf, notice.summary];
      return { subject: `${head}: ${name || notice.summary}`, paragraphs };
    }
    case 'question':
    case 'ask':
      return {
        subject: `Question: ${cardName(notice.card)}`,
        paragraphs: [cardName(notice.card), notice.question],
      };
    case 'declined':
      return {
        subject: `Needs a person: ${cardName(notice.card)}`,
        paragraphs: [cardName(notice.card), notice.reason],
      };
    case 'ended':
      return {
        subject: `Stopped: ${cardName(notice.card)}`,
        paragraphs: [cardName(notice.card), notice.text],
      };
    case 'question_update':
      return { subject: 'Update on a question', paragraphs: [updateLine(notice.update)] };
    case 'health':
      return { subject: `EDGAR: ${healthWords[notice.state]}`, paragraphs: [notice.summary] };
    default:
      notice satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Names a notice's run page link: by the card and step an ending named, or else as the run page.
 * @param notice The notice.
 * @returns The link's name.
 */
function runLinkName(notice: Notice): string {
  if (notice.kind === 'ended') return notice.link ?? 'Run page';
  if (notice.kind === 'question_update' && notice.update.kind === 'ended')
    return notice.update.link ?? 'Run page';
  return 'Run page';
}

/**
 * Lists a notice's links: its card, each pull request once in merge order, then the run's page; only web links are kept.
 * @param notice The notice.
 * @returns The links.
 */
function linksOf(notice: Notice): readonly MailLink[] {
  const card = 'card' in notice ? notice.card : undefined;
  const own = notice.kind === 'pulls_ready' || notice.kind === 'review_done' ? notice.pulls : [];
  const pulls = new Map<string, NoticePull>();
  for (const pull of [...own, ...(notice.context?.pulls ?? [])]) pulls.set(pull.url, pull);
  const links = [
    { label: cardName(card) || 'Card', url: webLink(card?.url) },
    ...[...pulls.values()].map((pull) => ({
      label: `${pull.repository}#${pull.number}: ${pull.title}`,
      url: webLink(pull.url),
    })),
    { label: runLinkName(notice), url: webLink(notice.context?.run) },
  ];
  return links.flatMap(({ label, url }) => (url === undefined ? [] : [{ label, url }]));
}

/**
 * Writes the mail of a notice: a short subject, the card, what happened or what is asked, the pull requests and the run's page.
 * @param notice The notice.
 * @returns The subject, the plain text and the html, every value escaped in the html.
 */
export function mailOf(notice: Notice): Mail {
  const content = contentOf(notice);
  return rendered(content.subject, content.paragraphs, linksOf(notice));
}
