import {
  ok,
  type NoticeDelivery,
  type NoticeRecipient,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { slack } from '../client/api';
import { footer } from '../format/markup';
import type { Accounts, SlackAccess } from './people';
import { eventType, textOf } from './post';

const operation = 'chat.postMessage';

/**
 * Sends a notice to one person as a direct message from Edgar's app, written as the channel post is, or as its plain sentences for a notice about EDGAR's own health, such as a daily summary; a person with no linked Slack account gets nothing.
 * shortcut: a direct message whose answer was lost is sent again on the retry, since the history of a person's direct messages is not read back; read it back with conversations.history once a duplicate is reported.
 * @param context The token and the host's fetcher.
 * @param people The mount's accounts, for the people a notice mentions.
 * @param delivery The notice and its operation id.
 * @param to The person.
 * @param signal Cancels the send.
 * @returns Nothing once Slack took it, or Slack's failure.
 */
export async function direct(
  context: SlackAccess,
  people: Accounts,
  delivery: NoticeDelivery,
  to: NoticeRecipient,
  signal: AbortSignal,
): Promise<Result<void, ProviderError>> {
  const channel = to.slackUser;
  if (channel === undefined) return ok(undefined);
  const notice = delivery.notice;
  const written =
    notice.kind === 'health' ? ok(notice.summary) : await textOf(notice, people, signal);
  if (!written.ok) return written;
  const last = footer(notice.context, []);
  const body = {
    channel,
    text: last === '' ? written.value : `${written.value}\n${last}`,
    unfurl_links: false,
    unfurl_media: false,
    metadata: { event_type: eventType, event_payload: { op: delivery.operationId } },
  };
  const token = context.environment.SLACK_BOT_TOKEN;
  const answer = await slack(
    { method: operation, body, target: channel, token, fetch: context.fetch },
    signal,
  );
  return answer.ok ? ok(undefined) : answer;
}
