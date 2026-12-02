import {
  err,
  ok,
  problem,
  type NoticeDelivery,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { slack } from '../client/api';
import { badAnswer } from '../client/mapping';
import { errors } from '../error';
import type { Accounts, OwnAccount, SlackAccess } from './people';
import { eventType, type SlackContext } from './post';
import { placeOf, threadOf, type Place } from './thread';

/** The most pages read back before giving up; 200 messages each. */
const maximumPages = 5;

const Message = z.object({
  ts: z.string().max(40),
  user: z.string().max(40).optional(),
  bot_id: z.string().max(40).optional(),
  metadata: z
    .object({
      event_type: z.string().max(100),
      event_payload: z.object({ op: z.unknown().optional() }),
    })
    .optional(),
});

const Page = z.object({
  messages: z.array(Message).max(1000),
  response_metadata: z.object({ next_cursor: z.string().max(500).optional() }).optional(),
});

/**
 * Tells whether a message is one Edgar's own bot posted for this operation.
 * @param message The message.
 * @param self Edgar's bot user and bot.
 * @param operationId The operation id.
 * @returns True only for its own post carrying the operation.
 */
function ours(message: z.output<typeof Message>, self: OwnAccount, operationId: string): boolean {
  return (
    message.bot_id === self.botId &&
    message.user === self.userId &&
    message.metadata?.event_type === eventType &&
    message.metadata.event_payload.op === operationId
  );
}

/**
 * Reads one page of a channel's history, or of a thread's replies for an update.
 * @param context The token and the fetcher.
 * @param place The channel, and the parent message for an update.
 * @param cursor The page's cursor, empty for the first.
 * @param signal Cancels the read.
 * @returns The page, or the classified failure.
 */
async function page(
  context: SlackAccess,
  place: Place,
  cursor: string,
  signal: AbortSignal,
): Promise<Result<z.output<typeof Page>, ProviderError>> {
  const method = place.parent === undefined ? 'conversations.history' : 'conversations.replies';
  const query = {
    channel: place.channel,
    ...(place.parent === undefined ? {} : { ts: place.parent }),
    limit: '200',
    include_all_metadata: 'true',
    ...(cursor === '' ? {} : { cursor }),
  };
  const token = context.environment.SLACK_BOT_TOKEN;
  const answer = await slack(
    { method, query, target: place.channel, token, fetch: context.fetch },
    signal,
  );
  if (!answer.ok) return answer;
  const parsed = Page.safeParse(answer.value);
  if (parsed.success) return ok(parsed.data);
  return err(
    badAnswer({ operation: method, target: place.channel, read: true }, parsed.error.issues),
  );
}

/**
 * Reads back the latest messages for a post Edgar's own bot made under this operation, a bounded number of pages; a health notice, which Slack never posts, is found at once under its operation id.
 * shortcut: a notice posted to one person is absent, so one whose answer was lost is sent again; open their conversation and read it back once a duplicate is reported.
 * @param context The token, the fetcher and the channels.
 * @param people The mount's accounts, for Edgar's own identity.
 * @param delivery The notice and its operation id.
 * @param signal Cancels the reads.
 * @returns The post's thread, the operation id for a health notice, `absent`, or `error_slack_readback_incomplete` past the last page.
 */
export async function find(
  context: SlackContext,
  people: Accounts,
  delivery: NoticeDelivery,
  signal: AbortSignal,
): Promise<Result<{ readonly thread: string } | 'absent', ProviderError>> {
  if (delivery.notice.kind === 'health') return ok({ thread: delivery.operationId });
  const person = delivery.to?.chatUser;
  const place = placeOf(delivery.notice, context.options, 'conversations.history', person);
  if (!place.ok) return place;
  if (person !== undefined && place.value.channel === person) return ok('absent');
  const self = await people.own(signal);
  if (!self.ok) return self;
  const hit = await seek(context, self.value, place.value, delivery.operationId, signal);
  if (!hit.ok) return hit;
  const { channel, parent } = place.value;
  return ok(
    hit.value === undefined ? 'absent' : { thread: threadOf(channel, parent ?? hit.value) },
  );
}

/**
 * Reads a channel's history, or a thread's replies, back for the message Edgar's own bot posted under this operation, a bounded number of pages.
 * @param context The token and the fetcher.
 * @param self Edgar's bot user and bot.
 * @param place The channel, and the parent message for a thread.
 * @param operationId The operation id the post carries.
 * @param signal Cancels the reads.
 * @returns The post's timestamp, undefined when it is not there, or `error_slack_readback_incomplete` past the last page.
 */
export async function seek(
  context: SlackAccess,
  self: OwnAccount,
  place: Place,
  operationId: string,
  signal: AbortSignal,
): Promise<Result<string | undefined, ProviderError>> {
  let cursor = '';
  for (let read = 0; read < maximumPages; read += 1) {
    const found = await page(context, place, cursor, signal);
    if (!found.ok) return found;
    const hit = found.value.messages.find((message) => ours(message, self, operationId));
    if (hit !== undefined) return ok(hit.ts);
    cursor = found.value.response_metadata?.next_cursor ?? '';
    if (cursor === '') return ok(undefined);
  }
  const found = problem(errors, 'error_slack_readback_incomplete', { target: place.channel });
  return err({
    ...badAnswer(
      { operation: 'conversations.history', target: place.channel, read: true },
      undefined,
    ),
    ...found,
  });
}
