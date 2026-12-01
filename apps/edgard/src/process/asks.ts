import type { ThreadChannel, ThreadReply } from '@edgar/extension-workflows';
import {
  askedLine,
  err,
  ok,
  problem,
  type CallFailure,
  type CardRequest,
  type Channel,
  type ChannelEvent,
  type ChannelOutcome,
  type Result,
  type RunId,
  type Tracker,
} from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import {
  deliveryRetryPolicy,
  enqueue,
  settlementOf,
  type OutboxMessage,
  type OutboxSent,
} from '@edgar/engine';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { errors } from '../error';
import type { Logger } from './logger';

/** A colleague's ask as a chat answer starts from it: its chat message id, its words, and the channel it goes back to. */
export interface ChannelAsk {
  readonly messageId: string;
  readonly text: string;
  readonly channel: ThreadChannel;
}

/** What a chat ask is taken with: who may ask, the start of its chat answer as the member an email names, which refuses with a code (not_member when no member has the email), a reply in the ask's thread, and the logger. */
export interface AskDependencies {
  readonly mayAsk: (email: string) => Promise<boolean>;
  readonly start: (email: string, ask: ChannelAsk) => Promise<Result<void, string>>;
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
  member: 'Sign in to EDGAR once, then ask me again.',
  unstarted: 'I could not take that ask; the reason is in my log.',
  unset: 'I cannot file cards from chat here: no tracker I read cards from files them.',
  failed: 'I could not file that as a card; the reason is in my log.',
} as const;

/** A mention of a Slack user, as Slack writes it in a message. */
const mentions = /<@[A-Z0-9]+>/g;

/** The most characters a card title from an ask keeps. */
const titleLength = 80;

/** The most characters of an ask that are asked and filed, within what an answer run and its card take. */
const askLength = 4000;

/**
 * Writes a card title from an ask: its words without the mentions, on one line, cut to 80 characters.
 * @param text What the person wrote.
 * @returns The title, empty when the ask is only a mention.
 */
export function titleOf(text: string): string {
  const plain = text.replace(mentions, '').replace(/\s+/g, ' ').trim();
  return plain.length <= titleLength ? plain : `${plain.slice(0, titleLength - 1).trimEnd()}…`;
}

/** Why an ask is not taken, as the line Edgar answers with. */
type Refusal = 'outside' | 'role' | 'empty';

/**
 * Decides whether an ask may be taken: by a colleague with an address, who is an operator or admin, with words after the mention.
 * @param dependencies Who may ask.
 * @param event The message.
 * @param title The card title the ask gives.
 * @returns Why it is refused, or undefined when it may be taken.
 */
async function refusalOf(
  dependencies: AskDependencies,
  event: ChatMessage,
  title: string,
): Promise<Refusal | undefined> {
  const email = event.actor.email;
  if (event.actor.trust !== 'team' || email === undefined) return 'outside';
  if (!(await dependencies.mayAsk(email))) return 'role';
  return title === '' ? 'empty' : undefined;
}

/**
 * Derives the chat message id of an ask from its own id in the chat, the same each time the ask is heard.
 * @param id The message's own id in the chat.
 * @returns A uuid made from the id's sha256.
 */
function messageIdOf(id: string): string {
  const hex = createHash('sha256').update(`chat:${id}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Takes a colleague's ask as a chat answer run, as the member their email names, which answers a question in the ask's thread or reads the ask as work, which is then filed as a card assigned to Edgar; the answer is keyed by the ask's own message, so an ask heard twice starts one answer and two asks in one thread start two. A reply under Edgar's own post is left alone, anyone outside the team is told Edgar answers only colleagues, and a colleague who is not an operator or admin, as a card's author must be for its run to change code, is told so.
 * shortcut: an answer run that fails says nothing more in the ask's thread, and its failure shows in the web app's chat; post a failure line once runs tell their asks how they ended.
 * @param dependencies The start, the reply and the logger.
 * @param event The message.
 * @returns accepted once the answer run is started; refused otherwise.
 */
export async function takeAsk(
  dependencies: AskDependencies,
  event: ChatMessage,
): Promise<ChannelOutcome> {
  const { start, reply, logger } = dependencies;
  if (!event.opens) return 'refused';
  const email = event.actor.email;
  const title = titleOf(event.text);
  const refusal = await refusalOf(dependencies, event, title);
  if (refusal !== undefined || email === undefined) {
    logger.log('info', 'chat ask refused', { reason: refusal ?? 'outside' });
    await reply(event.thread, askLines[refusal ?? 'outside']);
    return 'refused';
  }
  await reply(event.thread, askLines.working);
  const text = event.text.replace(mentions, '').trim().slice(0, askLength);
  const card = { key: `chat:${event.id}`, title, body: `${text}\n\n${askedLine(email)}` };
  const channel = { thread: event.thread, card };
  const ask = { messageId: messageIdOf(event.id), text, channel };
  const started = await start(email, ask);
  if (started.ok) {
    logger.log('info', 'chat ask taken', {});
    return 'accepted';
  }
  logger.log('info', 'chat ask refused', { reason: started.error });
  await reply(event.thread, started.error === 'not_member' ? askLines.member : askLines.unstarted);
  return 'refused';
}

/** The outbox subscriber that posts the answer of an ask heard on a chat channel, or files it as work. */
export const askSubscriber = 'channel';

/** An answered ask as its outbox row keeps it: its thread in the chat, its in-app thread, the answer, the card it files and whether it is work. */
const AnsweredAsk = z.strictObject({
  thread: z.string().min(1),
  chat: z.string().min(1),
  text: z.string(),
  work: z.boolean(),
  card: z.strictObject({ key: z.string(), title: z.string(), body: z.string() }),
});

/**
 * Owes the answer of an ask heard on a chat channel in the transaction of its answer step; a repeat of its key is kept once, and a reply from no chat channel owes nothing.
 * @param open The step's transaction.
 * @param runId The answer run.
 * @param reply The reply the run owes.
 * @returns Once the answer is stored.
 */
export async function enqueueAsk(
  open: DatabaseTransaction,
  runId: RunId,
  reply: ThreadReply,
): Promise<void> {
  const { channel } = reply;
  if (channel === undefined) return;
  const { thread, card, work } = channel;
  await enqueue(open, {
    subscriber: askSubscriber,
    runId,
    dedupeKey: reply.key,
    payload: { thread, chat: reply.item.upstreamId, text: reply.text, work, card },
    maxAttempts: deliveryRetryPolicy.attempts,
  });
}

/** What an answered ask is delivered with: the channel, the filing of the first tracker Edgar feeds from that files cards, and the web app's address. */
export interface AskDelivery {
  readonly channel: Channel | undefined;
  readonly file: Tracker['file'];
  readonly web: string | undefined;
}

/**
 * Files an ask for work and words what happened; a filing the outbox tries again says nothing yet, and only one given up says it failed.
 * @param file The filing, if a tracker files cards.
 * @param card The card.
 * @param message The claimed outbox message, whose attempts tell whether it is tried again.
 * @param signal Cancels the filing.
 * @returns The line to post, none while the filing is tried again, and the filing's failure, with its own retry state, if it failed.
 */
async function filed(
  file: Tracker['file'],
  card: CardRequest,
  message: OutboxMessage,
  signal: AbortSignal,
): Promise<{ readonly text: string | undefined; readonly failure?: CallFailure }> {
  if (file === undefined) return { text: askLines.unset };
  const done = await file(card, signal);
  if (!done.ok) {
    const again = settlementOf(done, message.attempts, message.maxAttempts) === 'retrying';
    return { text: again ? undefined : askLines.failed, failure: done.error };
  }
  const { key, url } = done.value;
  return { text: `Filed ${key} and assigned it to myself - follow it there: ${url}` };
}

/**
 * Delivers an answered ask in its thread: an answer is posted, ending with where to continue in the web app when its address is set, and an ask for work is filed as its card, keyed by the ask's message, and where it is said; a failed post, or a filing that fails for now, is handed back for the outbox to try again, which files the same card again.
 * A message sent again after an earlier try is read back first: its reply carries the message's operation, so a reply that landed before its answer was lost is not posted twice.
 * @param dependencies The channel, the filing and the web app's address.
 * @param message The claimed outbox message.
 * @param signal Cancels the calls.
 * @returns Nothing once posted, skipped with no channel, the post's failure, the filing's failure with its own retry state, said in the thread once it is given up, or error_chat_ask_invalid for good.
 */
export async function deliverAsk(
  dependencies: AskDelivery,
  message: OutboxMessage,
  signal: AbortSignal,
): Promise<Result<OutboxSent, CallFailure>> {
  const { channel, web } = dependencies;
  if (channel === undefined) return ok('skipped');
  const ask = AnsweredAsk.safeParse(message.payload);
  if (!ask.success) {
    const invalid = problem(errors, 'error_chat_ask_invalid', { row: message.id });
    return err({ ...invalid, retry: 'permanent', progress: 'not_sent' });
  }
  const { thread, chat, text, work, card } = ask.data;
  const operationId = `ask:${message.id}`;
  if (message.attempts > 1 && channel.replied !== undefined) {
    const seen = await channel.replied(thread, operationId, signal);
    if (!seen.ok) return seen;
    if (seen.value) return ok(undefined);
  }
  const continued =
    web === undefined ? text : `${text}\n\nContinue in EDGAR: ${web}/chat?thread=${chat}`;
  const said = work ? await filed(dependencies.file, card, message, signal) : { text: continued };
  if (said.text !== undefined) {
    const sent = await channel.reply(thread, said.text, signal, operationId);
    if (!sent.ok) return sent;
  }
  return said.failure === undefined ? ok(undefined) : err(said.failure);
}
