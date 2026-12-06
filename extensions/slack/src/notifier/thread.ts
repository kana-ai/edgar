import { err, ok, problem, type Notice, type ProviderError, type Result } from '@edgar/core';
import { notSent } from '../client/mapping';
import { errors } from '../error';

/** A Slack channel id: a public (C) or private (G) channel. */
export const channelPattern = /^[CG][A-Z0-9]{8,12}$/;

/** A Slack conversation a message was posted in: a channel (C, G) or a direct message (D). */
export const conversationPattern = /^[CDG][A-Z0-9]{8,12}$/;

const threadPattern = /^([CDG][A-Z0-9]{8,12}):([0-9]{10}\.[0-9]{6})$/;

/** The channels a mount posts in: announcements to requests, questions to questions. */
export interface Channels {
  readonly requests?: string | undefined;
  readonly questions?: string | undefined;
}

/** A notice Slack posts: every notice but EDGAR's own health, which goes by email only. */
export type SlackNotice = Exclude<Notice, { readonly kind: 'health' }>;

/** Where a notice goes: a channel, and the timestamp of the message it replies under for an update. */
export interface Place {
  readonly channel: string;
  readonly parent: string | undefined;
}

const optionOf = {
  pulls_ready: 'requests',
  review_done: 'requests',
  question: 'questions',
  declined: 'questions',
  ended: 'questions',
  question_update: 'questions',
  ask: 'questions',
} as const satisfies Record<SlackNotice['kind'], keyof Channels>;

/**
 * Writes the thread a post returns: its channel and its timestamp.
 * @param channel The channel.
 * @param ts The message's timestamp.
 * @returns The thread, as channel:timestamp.
 */
export function threadOf(channel: string, ts: string): string {
  return `${channel}:${ts}`;
}

/**
 * Reads a thread back into its channel and the timestamp of the message it is under.
 * @param thread The thread, as channel:timestamp.
 * @returns The place, or undefined for any other text.
 */
export function partsOf(thread: string): Place | undefined {
  const match = threadPattern.exec(thread);
  const [channel, parent] = [match?.[1], match?.[2]];
  return channel === undefined || parent === undefined ? undefined : { channel, parent };
}

/**
 * Says whether a thread is in a direct message with one person.
 * @param thread The thread, as channel:timestamp.
 * @returns True for a direct message.
 */
export function holds(thread: string): boolean {
  return partsOf(thread)?.channel.startsWith('D') === true;
}

/**
 * Finds where a notice goes: the thread an update, an ask or a review done names, checked strictly, else the person it is for, else the mount's channel for its kind.
 * @param notice The notice.
 * @param channels The mount's channels.
 * @param operation The Slack method that needs it, for the failure.
 * @param person The Slack user id of the person it is for, if any.
 * @returns The place, or why nothing can be sent.
 */
export function placeOf(
  notice: SlackNotice,
  channels: Channels,
  operation: string,
  person?: string,
): Result<Place, ProviderError> {
  const threaded =
    notice.kind === 'question_update' || notice.kind === 'ask' || notice.kind === 'review_done';
  const thread = threaded ? notice.thread : undefined;
  if (thread !== undefined) {
    const place = partsOf(thread);
    if (place !== undefined) return ok(place);
    const found = problem(errors, 'error_slack_thread_invalid', {
      thread: JSON.stringify(thread.slice(0, 80)),
    });
    return err(notSent(found, { operation, target: undefined, read: false }));
  }
  if (person !== undefined) return ok({ channel: person, parent: undefined });
  const option = optionOf[notice.kind];
  const channel = channels[option];
  if (channel !== undefined) return ok({ channel, parent: undefined });
  const found = problem(errors, 'error_slack_channel_unset', { option, notice: notice.kind });
  return err(notSent(found, { operation, target: undefined, read: false }));
}
