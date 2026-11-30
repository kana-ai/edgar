import {
  ok,
  type ExtensionState,
  type Fetcher,
  type Logger,
  type ProviderError,
  type Result,
  type Secret,
} from '@edgar/core';
import { slack } from '../client/api';
import { shownName } from '../format/markup';
import { mentions, type Accounts } from '../notifier/people';
import { eventType } from '../notifier/post';
import { changeAsks, readAsks, type OpenAsk } from './asks';

/** What a reminder pass needs: the bot token, the fetcher, the state, the logger and how long an ask waits before a reminder. */
export interface ReminderContext {
  readonly options: { readonly reminderHours: number };
  readonly environment: { readonly SLACK_BOT_TOKEN: Secret };
  readonly fetch: Fetcher;
  readonly state: ExtensionState;
  readonly log: Logger;
}

/**
 * Writes a reminder, tagging everyone who can act.
 * @param ask The open ask.
 * @param people The mount's accounts.
 * @param signal Cancels the lookups.
 * @returns The reminder text, or the lookup that failed.
 */
async function reminderText(
  ask: OpenAsk,
  people: Accounts,
  signal: AbortSignal,
): Promise<Result<string, ProviderError>> {
  const emails = ask.people.map((person) => person.email ?? undefined);
  const ids = await mentions(people, emails, signal);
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
 * Reminds, under its thread, every ask that has waited the mount's reminder hours since it was asked or last reminded; the time is saved before posting, and only the asks that write claimed from the list it wrote over are posted, so a reminder is never posted twice and a failed one waits for the next window.
 * @param context The token, the fetcher, the state, the logger and the reminder hours.
 * @param people The mount's accounts.
 * @param now The time, in milliseconds.
 * @param signal Cancels the pass.
 * @returns Nothing; failures are logged.
 */
export async function remind(
  context: ReminderContext,
  people: Accounts,
  now: number,
  signal: AbortSignal,
): Promise<void> {
  const read = await readAsks(context.state);
  if (!read.ok) return context.log.warn('slack reminders skipped', { code: read.error.code });
  const isDue = (ask: OpenAsk): boolean =>
    now - ask.at >= context.options.reminderHours * 3_600_000;
  if (!read.value.asks.some(isDue)) return undefined;
  const claim: { asks: readonly OpenAsk[] } = { asks: [] };
  const kept = await changeAsks(context.state, (asks) => {
    claim.asks = asks.filter(isDue);
    return asks.map((ask) => (isDue(ask) ? { ...ask, at: now } : ask));
  });
  if (!kept.ok) return context.log.warn('slack reminders skipped', { code: kept.error.code });
  for (const ask of claim.asks) {
    const [channel, parent] = ask.thread.split(':');
    const text = await reminderText(ask, people, signal);
    if (!text.ok) {
      context.log.warn('slack reminder not posted', { code: text.error.code });
      continue;
    }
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
  return undefined;
}
