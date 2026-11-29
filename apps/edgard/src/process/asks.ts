import { askedLine, type ChannelEvent, type ChannelOutcome, type Tracker } from '@edgar/core';
import type { Logger } from './logger';

/** What a chat ask is filed with: who may ask for work, the filing of the first tracker Edgar feeds from that files cards, a reply in the ask's thread, and the logger. */
export interface AskDependencies {
  readonly mayAsk: (email: string) => boolean;
  readonly file: NonNullable<Tracker['file']> | undefined;
  readonly reply: (thread: string, text: string) => Promise<void>;
  readonly logger: Logger;
}

/** A message a person wrote in a chat. */
type ChatMessage = Extract<ChannelEvent, { readonly kind: 'message' }>;

/** What Edgar says in an ask's thread. */
export const askLines = {
  outside: 'Sorry - I only answer colleagues in this workspace.',
  role: 'Only an operator or admin of EDGAR may ask me for work; ask one to file it.',
  empty: 'What should I do? Write it after the mention.',
  working: 'On it.',
  unset: 'I cannot file cards from chat here: no tracker I read cards from files them.',
  failed: 'I could not file that as a card; the reason is in my log.',
} as const;

const mentions = /<@[A-Z0-9]+>/g;

const titleLength = 80;

/**
 * Writes a card title from an ask: its words without the mentions, on one line, cut to 80 characters.
 * @param text What the person wrote.
 * @returns The title, empty when the ask is only a mention.
 */
export function titleOf(text: string): string {
  const plain = text.replace(mentions, '').replace(/\s+/g, ' ').trim();
  return plain.length <= titleLength ? plain : `${plain.slice(0, titleLength - 1).trimEnd()}…`;
}

/** Why an ask is not filed, as the line Edgar answers with. */
type Refusal = Exclude<keyof typeof askLines, 'working' | 'failed'>;

/**
 * Decides whether an ask may be filed: by a colleague with an address, who is an operator or admin, with words after the mention, where a tracker files cards.
 * @param dependencies Who may ask, and the filing.
 * @param event The message.
 * @param title The card title the ask gives.
 * @returns Why it is refused, or undefined when it may be filed.
 */
function refusalOf(
  dependencies: AskDependencies,
  event: ChatMessage,
  title: string,
): Refusal | undefined {
  const email = event.actor.email;
  if (event.actor.trust !== 'team' || email === undefined) return 'outside';
  if (!dependencies.mayAsk(email)) return 'role';
  if (title === '') return 'empty';
  return dependencies.file === undefined ? 'unset' : undefined;
}

/**
 * Files a colleague's ask as a card assigned to Edgar, whose feeder then starts its run, and says so in the ask's thread; the card is keyed by the ask's own message, so an ask heard twice files one card and two asks in one thread file two. A reply under Edgar's own post is left alone, anyone outside the team is told Edgar answers only colleagues, and a colleague who is not an operator or admin, as a card's author must be for its run to change code, is told so.
 * shortcut: every ask is filed as work, and the run's triage declines one that asks for nothing to change; read the ask's intent, and answer a question in the thread, once chat turns run from a chat app.
 * @param dependencies The filing, the reply and the logger.
 * @param event The message.
 * @param signal Cancels the filing.
 * @returns accepted once the card is filed; refused otherwise.
 */
export async function fileAsk(
  dependencies: AskDependencies,
  event: ChatMessage,
  signal: AbortSignal,
): Promise<ChannelOutcome> {
  const { file, reply, logger } = dependencies;
  if (!event.opens) return 'refused';
  const email = event.actor.email;
  const title = titleOf(event.text);
  const refusal = refusalOf(dependencies, event, title);
  if (refusal !== undefined || file === undefined || email === undefined) {
    logger.log('info', 'chat ask refused', { reason: refusal ?? 'unset' });
    await reply(event.thread, askLines[refusal ?? 'unset']);
    return 'refused';
  }
  await reply(event.thread, askLines.working);
  const body = `${event.text.replace(mentions, '').trim()}\n\n${askedLine(email)}`;
  const filed = await file({ key: `chat:${event.id}`, title, body }, signal);
  if (!filed.ok) {
    logger.log('error', 'chat ask not filed', { code: filed.error.code });
    await reply(event.thread, askLines.failed);
    return 'refused';
  }
  logger.log('info', 'chat ask filed', { card: filed.value.key });
  const { key, url } = filed.value;
  await reply(event.thread, `Filed ${key} and assigned it to myself - follow it there: ${url}`);
  return 'accepted';
}
