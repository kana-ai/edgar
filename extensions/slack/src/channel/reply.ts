import { err, ok, problem, type ProviderError, type Result } from '@edgar/core';
import { slack } from '../client/api';
import { notSent } from '../client/mapping';
import { errors } from '../error';
import { escaped } from '../format/markup';
import type { SlackAccess } from '../notifier/people';
import { partsOf } from '../notifier/thread';

const operation = 'chat.postMessage';

/**
 * Posts plain text under a thread an event named, escaped so nothing in it is read as a mention, a broadcast or a link, unfurling nothing.
 * @param context The bot token and the fetcher.
 * @param thread The thread, as channel:timestamp.
 * @param text The text.
 * @param signal Cancels the post.
 * @returns Nothing, or why it was not posted; a thread that does not read is `error_slack_thread_invalid`.
 */
export async function reply(
  context: SlackAccess,
  thread: string,
  text: string,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const place = partsOf(thread);
  if (place === undefined) {
    const found = problem(errors, 'error_slack_thread_invalid', {
      thread: JSON.stringify(thread.slice(0, 80)),
    });
    return err(notSent(found, { operation, target: undefined, read: false }));
  }
  const body = {
    channel: place.channel,
    text: escaped(text),
    thread_ts: place.parent,
    unfurl_links: false,
    unfurl_media: false,
  };
  const token = context.environment.SLACK_BOT_TOKEN;
  const request = { method: operation, body, target: place.channel, token, fetch: context.fetch };
  const answer = await slack(request, signal);
  return answer.ok ? ok(undefined) : answer;
}
