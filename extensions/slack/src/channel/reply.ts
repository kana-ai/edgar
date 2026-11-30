import { err, ok, problem, type ProviderError, type Result } from '@edgar/core';
import { slack } from '../client/api';
import { notSent } from '../client/mapping';
import { errors } from '../error';
import { escaped } from '../format/markup';
import { seek } from '../notifier/find';
import type { Accounts, SlackAccess } from '../notifier/people';
import { eventType } from '../notifier/post';
import { partsOf, type Place } from '../notifier/thread';

const operation = 'chat.postMessage';

/**
 * Reads a thread an event named into its channel and parent message.
 * @param thread The thread, as channel:timestamp.
 * @returns The place, or `error_slack_thread_invalid`, sent nowhere.
 */
function placeOf(thread: string): Result<Place, ProviderError> {
  const place = partsOf(thread);
  if (place !== undefined) return ok(place);
  const found = problem(errors, 'error_slack_thread_invalid', {
    thread: JSON.stringify(thread.slice(0, 80)),
  });
  return err(notSent(found, { operation, target: undefined, read: false }));
}

/**
 * Posts plain text under a thread an event named, escaped so nothing in it is read as a mention, a broadcast or a link, unfurling nothing; an operation rides along in the post's metadata, as on every notice, so `replied` finds it again.
 * @param context The bot token and the fetcher.
 * @param thread The thread, as channel:timestamp.
 * @param text The text.
 * @param signal Cancels the post.
 * @param operationId The operation the post carries, if any.
 * @returns Nothing, or why it was not posted; a thread that does not read is `error_slack_thread_invalid`.
 */
export async function reply(
  context: SlackAccess,
  thread: string,
  text: string,
  signal: AbortSignal,
  operationId?: string,
): Promise<Result<void, ProviderError>> {
  const read = placeOf(thread);
  if (!read.ok) return read;
  const place = read.value;
  const body = {
    channel: place.channel,
    text: escaped(text),
    thread_ts: place.parent,
    unfurl_links: false,
    unfurl_media: false,
    ...(operationId === undefined
      ? {}
      : { metadata: { event_type: eventType, event_payload: { op: operationId } } }),
  };
  const token = context.environment.SLACK_BOT_TOKEN;
  const request = { method: operation, body, target: place.channel, token, fetch: context.fetch };
  const answer = await slack(request, signal);
  return answer.ok ? ok(undefined) : answer;
}

/**
 * Tells whether Edgar's own bot already replied in a thread under this operation, reading the thread's replies back.
 * @param context The bot token and the fetcher.
 * @param people The mount's accounts, for Edgar's own identity.
 * @param thread The thread, as channel:timestamp.
 * @param operationId The operation the reply carries.
 * @param signal Cancels the reads.
 * @returns Whether the reply is there, or why the thread could not be read back.
 */
export async function replied(
  context: SlackAccess,
  people: Accounts,
  thread: string,
  operationId: string,
  signal: AbortSignal,
): Promise<Result<boolean, ProviderError>> {
  const place = placeOf(thread);
  if (!place.ok) return place;
  const self = await people.own(signal);
  if (!self.ok) return self;
  const hit = await seek(context, self.value, place.value, operationId, signal);
  return hit.ok ? ok(hit.value !== undefined) : hit;
}
