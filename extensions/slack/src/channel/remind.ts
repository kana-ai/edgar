import {
  ok,
  type ExtensionState,
  type Fetcher,
  type LinkedChatAccounts,
  type LiveQuestions,
  type NoticePerson,
  type Logger,
  type Problem,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { slack } from '../client/api';
import { shownName } from '../format/markup';
import { mentions, type Accounts } from '../notifier/people';
import { eventType } from '../notifier/post';
import { changeAsks, isClosed, readAsks, standingOf, type OpenAsk, type Standing } from './asks';

/** What a reminder pass needs: the bot token, the fetcher, the state, the logger and how long an ask waits before a reminder. */
export interface ReminderContext {
  readonly options: { readonly reminderHours: number };
  readonly environment: { readonly SLACK_BOT_TOKEN: Secret };
  readonly fetch: Fetcher;
  readonly state: ExtensionState;
  readonly log: Logger;
}

/**
 * Names the people an ask is for as they stand now: each with the chat account the host says they linked now, so a later link or unlink counts, or with the account kept when it was asked while the host cannot tell or has no such lookup.
 * @param ask The open ask.
 * @param linked The host's lookup of who linked which chat account, if it has one.
 * @returns The people, in order.
 */
async function peopleNow(
  ask: OpenAsk,
  linked: LinkedChatAccounts | undefined,
): Promise<readonly NoticePerson[]> {
  const lower = (email: string | null): string => email?.trim().toLowerCase() ?? '';
  const emails = ask.people.map((person) => lower(person.email)).filter((email) => email !== '');
  const now = linked === undefined ? undefined : await linked(emails);
  return ask.people.map((person) => {
    const chatUser = now?.ok === true ? now.value.get(lower(person.email)) : person.chatUser;
    const email = person.email ?? undefined;
    return { name: person.name, email, ...(chatUser === undefined ? {} : { chatUser }) };
  });
}

/**
 * Writes a reminder, tagging everyone who can act.
 * @param ask The open ask.
 * @param people The mount's accounts.
 * @param signal Cancels the lookups.
 * @param linked The host's lookup of who linked which chat account, if it has one.
 * @returns The reminder text, or the lookup that failed.
 */
async function reminderText(
  ask: OpenAsk,
  people: Accounts,
  signal: AbortSignal,
  linked: LinkedChatAccounts | undefined,
): Promise<Result<string, ProviderError>> {
  const ids = await mentions(people, await peopleNow(ask, linked), signal);
  if (!ids.ok) return ids;
  const names = ask.people.map((person, index) => {
    const id = ids.value[index];
    return id === undefined
      ? `*${shownName({ name: person.name, email: undefined })}*`
      : `<@${id}>`;
  });
  const what = ask.kind === 'question' ? 'an answer' : 'a decision';
  return ok(
    names.length === 0
      ? `Still waiting on ${what} here.`
      : `Still waiting on ${what} from ${names.join(', ')}.`,
  );
}

/**
 * Tells whether an ask may be reminded about: its run waits on a person, and of several asks of one question it is the one the question names now, else the last kept; an approval, and an ask nothing is known of, may.
 * @param ask The ask.
 * @param asks The open asks.
 * @param standing How the questions stand.
 * @returns True when it may.
 */
function remindable(ask: OpenAsk, asks: readonly OpenAsk[], standing: Standing): boolean {
  const own = ask.kind === 'question' ? standing.get(ask.id) : undefined;
  if (own === undefined) return true;
  if (own === null || !own.waits) return false;
  const questions = asks.filter((other) => other.kind === 'question');
  const named = questions.find((other) => other.id === own.current);
  const same = questions.filter((other) => standing.get(other.id)?.current === own.current);
  return ask === (named ?? same.at(-1));
}

/**
 * Drops the asks whose question is closed, and claims the due ones a person may be reminded about by saving the time first; the claim is made on the list it writes over, so a reminder is never posted twice. Nothing is written when there is nothing to drop or claim.
 * @param context The state, the logger and the reminder hours.
 * @param asks The asks the pass read.
 * @param standing How their questions stand.
 * @param now The time, in milliseconds.
 * @returns The claimed asks, or the state's problem.
 */
async function claimed(
  context: ReminderContext,
  asks: readonly OpenAsk[],
  standing: Standing,
  now: number,
): Promise<Result<readonly OpenAsk[], Problem>> {
  const closed = (ask: OpenAsk): boolean => isClosed(ask, standing);
  const due = (ask: OpenAsk, all: readonly OpenAsk[]): boolean =>
    now - ask.at >= context.options.reminderHours * 3_600_000 && remindable(ask, all, standing);
  if (!asks.some((ask) => closed(ask) || due(ask, asks))) return ok([]);
  const claim: { asks: readonly OpenAsk[]; dropped: number } = { asks: [], dropped: 0 };
  const kept = await changeAsks(context.state, (current) => {
    const open = current.filter((ask) => !closed(ask));
    claim.asks = open.filter((ask) => due(ask, open));
    claim.dropped = current.length - open.length;
    return open.map((ask) => (claim.asks.includes(ask) ? { ...ask, at: now } : ask));
  });
  if (!kept.ok) return kept;
  if (claim.dropped > 0) context.log.info('slack closed asks dropped', { count: claim.dropped });
  return ok(claim.asks);
}

/**
 * Posts one reminder under its ask's thread; a failure is logged, and the next window reminds again.
 * @param context The token, the fetcher and the logger.
 * @param ask The claimed ask.
 * @param people The mount's accounts.
 * @param signal Cancels the calls.
 * @param linked The host's lookup of who linked which chat account, if it has one.
 * @returns Nothing.
 */
async function postReminder(
  context: ReminderContext,
  ask: OpenAsk,
  people: Accounts,
  signal: AbortSignal,
  linked: LinkedChatAccounts | undefined,
): Promise<void> {
  const [channel, parent] = ask.thread.split(':');
  const text = await reminderText(ask, people, signal, linked);
  if (!text.ok) return context.log.warn('slack reminder not posted', { code: text.error.code });
  const body = {
    channel,
    thread_ts: parent,
    text: text.value,
    metadata: { event_type: eventType, event_payload: { op: `remind:${ask.id}:${ask.at}` } },
  };
  const token = context.environment.SLACK_BOT_TOKEN;
  const request = {
    method: 'chat.postMessage',
    body,
    target: channel,
    token,
    fetch: context.fetch,
  };
  const posted = await slack(request, signal);
  if (!posted.ok) context.log.warn('slack reminder not posted', { code: posted.error.code });
}

/**
 * Drops every ask whose question the host says is closed, then reminds, under its thread, every other ask that has waited the mount's reminder hours since it was asked or last reminded and whose run waits on a person; one question is reminded about once, and a failed reminder waits for the next window. While the host cannot tell, nothing is dropped or posted; a host with no lookup reminds about every ask.
 * @param context The token, the fetcher, the state, the logger and the reminder hours.
 * @param people The mount's accounts.
 * @param now The time, in milliseconds.
 * @param signal Cancels the pass.
 * @param live The host's lookup of how questions stand, if it has one.
 * @param linked The host's lookup of who linked which chat account, if it has one.
 * @returns Nothing; failures are logged.
 */
export async function remind(
  context: ReminderContext,
  people: Accounts,
  now: number,
  signal: AbortSignal,
  live?: LiveQuestions,
  linked?: LinkedChatAccounts,
): Promise<void> {
  const read = await readAsks(context.state);
  if (!read.ok) return context.log.warn('slack reminders skipped', { code: read.error.code });
  const { asks } = read.value;
  const standing = await standingOf(asks, live);
  if (!standing.ok)
    return context.log.warn('slack reminders skipped', { code: standing.error.code });
  const claim = await claimed(context, asks, standing.value, now);
  if (!claim.ok) return context.log.warn('slack reminders skipped', { code: claim.error.code });
  for (const ask of claim.value) await postReminder(context, ask, people, signal, linked);
  return undefined;
}
