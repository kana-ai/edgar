import {
  answerWhere,
  changeWords,
  endedSaid,
  type HealthState,
  type MergeRisk,
  type Notice,
  type NoticeCard,
  type NoticePerson,
  type NoticePull,
  type QuestionUpdate,
} from '@edgar/core';
import { rendered, webLink, type Mail, type MailLink } from './html';

/** What a question mail says in place of where to answer, since a reply to a mail is not read. */
export const mailAnswer =
  'Replies to this mail are not read. The card, the pull request, chat and the run page take answers.';

/** The recommended answer a question's full text names, which a mail never shows. */
const recommendation = /I recommend: [^.]*\./g;

/** What a mail says before its links: its subject and its paragraphs. */
interface Content {
  readonly subject: string;
  readonly paragraphs: readonly string[];
}

const healthWords = {
  started: 'Worker started',
  stopped: 'Worker stopped',
  unhealthy: 'Unhealthy',
  paused: 'New work paused or resumed',
  budget: 'Run out of budget',
  daily: 'Daily summary',
  test: 'Test email',
  key: 'A model key of yours is refused or limited',
} as const satisfies Record<HealthState, string>;

const endedWords = {
  finished: 'Finished',
  stopped: 'Stopped',
  cancelled: 'Cancelled',
} as const satisfies Record<Extract<Notice, { readonly kind: 'ended' }>['outcome'], string>;

/**
 * Names a card by its short key and what is said of it, or what is said alone when it has no short key.
 * @param card The card, if any.
 * @param what What is said of it: the title, or the change.
 * @returns The headline, empty when there is nothing to say.
 */
function headline(card: NoticeCard | undefined, what: string): string {
  const id = card?.id?.trim() ?? '';
  return id === '' ? what : [id, what].filter((part) => part !== '').join(' - ');
}

/**
 * Names a card by its short key and title, or its title alone.
 * @param card The card, if any.
 * @returns The name, empty when there is no card.
 */
function cardName(card: NoticeCard | undefined): string {
  return card === undefined ? '' : headline(card, card.title.trim());
}

/**
 * Says where a card came from in lower case, in parentheses, with its leading space.
 * @param source The feeder's name, if any.
 * @returns The words, or nothing.
 */
function fromWords(source: string | undefined): string {
  const name = source?.trim().toLowerCase() ?? '';
  return name === '' ? '' : ` (${name})`;
}

/**
 * A card's title and where it came from, as a question names it: the source is left out when the title already ends with it.
 * @param card The card.
 * @returns The title with its source.
 */
function titled(card: NoticeCard): string {
  const title = card.title.trim();
  const source = card.source?.trim().toLowerCase() ?? '';
  return title.toLowerCase().endsWith(`(${source})`) ? title : `${title}${fromWords(source)}`;
}

/**
 * The first line of a ready pull request or a review done: the kind of change and its summary, then where it came from, as `Bug-fix: summary (source)`; a review done is summed up by the title of its first pull request, as its announcement was, or by its card's title when it lists none.
 * @param notice The pulls ready or review done notice.
 * @returns The words.
 */
function readyWords(
  notice: Extract<Notice, { readonly kind: 'pulls_ready' | 'review_done' }>,
): string {
  const kind = notice.change === undefined ? '' : changeWords[notice.change];
  const summary =
    notice.kind === 'pulls_ready'
      ? notice.summary
      : (notice.pulls[0]?.title ?? notice.card?.title ?? '');
  const said = summary.trim();
  const what = kind !== '' && said !== '' ? `${kind}: ${said}` : kind || said;
  return `${what}${fromWords(notice.source ?? notice.card?.source)}`.trim();
}

/**
 * The merge risk of a review done, as its chat message says it: the level with each reason, then what a reviewer must know; a low or unrated risk shows only its notices, and nothing without them.
 * @param risk The risk, if judged.
 * @returns The lines, one paragraph, or nothing.
 */
function riskWords(risk: MergeRisk | undefined): string {
  if (risk === undefined) return '';
  const told = [
    ...new Set(risk.notices.map((notice) => notice.trim()).filter((notice) => notice !== '')),
  ];
  const rated = risk.level !== undefined && risk.level !== 'low';
  if (!rated && told.length === 0) return '';
  const level = risk.level;
  const head =
    level === undefined
      ? 'Merge risk:'
      : `Merge risk - ${level.charAt(0).toUpperCase()}${level.slice(1)}:`;
  const reasons = rated ? risk.reasons.map((reason) => reason.trim()) : [];
  const lines = [...reasons, ...told].filter((line) => line !== '');
  return [head, ...lines.map((line) => `- ${line}`)].join('\n');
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
        ? `Answered by ${personName(update.by)}. Picking it back up.`
        : `Answered by ${personName(update.by)}: ${update.answer}`;
    case 'taken':
      return `This has been taken by ${personName(update.by)}.`;
    case 'ended':
      return update.said ?? endedSaid[update.outcome];
    default:
      update satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Picks a mail's subject and paragraphs for each kind of notice; a ready pull request or a done review leads with the same headline, says on whose behalf, by name, and a done review shows its merge risk and ends with what the review did.
 * @param notice The notice.
 * @returns The subject and paragraphs.
 */
function contentOf(notice: Notice): Content {
  switch (notice.kind) {
    case 'pulls_ready': {
      const name = headline(notice.card, readyWords(notice));
      const asker = notice.behalf === undefined ? 'somebody' : personName(notice.behalf);
      const behalf = asker === 'somebody' ? '' : `On behalf of ${asker}.`;
      return { subject: `Ready for review: ${name}`, paragraphs: [name, behalf] };
    }
    case 'review_done': {
      const name = headline(notice.card, readyWords(notice));
      const asker = notice.behalf === undefined ? 'somebody' : personName(notice.behalf);
      const behalf = asker === 'somebody' ? '' : `On behalf of ${asker}.`;
      return {
        subject: `Review done: ${name || notice.summary}`,
        paragraphs: [name, behalf, riskWords(notice.risk), notice.summary],
      };
    }
    case 'question':
    case 'ask':
      return {
        subject: `Requires a human: ${headline(notice.card, titled(notice.card))}`,
        paragraphs: [
          headline(notice.card, titled(notice.card)),
          notice.question.replaceAll(answerWhere, '').replace(recommendation, '').trim(),
          mailAnswer,
        ],
      };
    case 'declined':
      return {
        subject: `Requires a human: ${cardName(notice.card)}`,
        paragraphs: [cardName(notice.card), notice.reason],
      };
    case 'ended':
      return {
        subject: `${endedWords[notice.outcome]}: ${cardName(notice.card)}`,
        paragraphs: [cardName(notice.card), notice.text],
      };
    case 'question_update':
      return { subject: 'Update on a question', paragraphs: [updateLine(notice.update)] };
    case 'health':
      return {
        subject: `EDGAR needs a look: ${healthWords[notice.state]}`,
        paragraphs: [notice.summary],
      };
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
    {
      label: 'Original finding',
      url: webLink(notice.kind === 'review_done' ? undefined : card?.finding),
    },
    { label: runLinkName(notice), url: webLink(notice.context?.run) },
  ];
  return links.flatMap(({ label, url }) => (url === undefined ? [] : [{ label, url }]));
}

/**
 * Writes the mail of a notice: a short subject, the card, what happened or what is asked, the pull requests and the run's page.
 * @param notice The notice.
 * @param forPerson The address of the person whose own notice a list gets instead of them, which leads the subject, if any.
 * @returns The subject, the plain text and the html, every value escaped in the html.
 */
export function mailOf(notice: Notice, forPerson?: string): Mail {
  const content = contentOf(notice);
  const subject =
    forPerson === undefined ? content.subject : `For ${forPerson}: ${content.subject}`;
  return rendered(subject, content.paragraphs, linksOf(notice));
}
