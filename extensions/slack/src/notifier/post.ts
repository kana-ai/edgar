import {
  err,
  ok,
  problem,
  type Notice,
  type NoticeDelivery,
  type NoticePull,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { slack } from '../client/api';
import { badAnswer, notSent } from '../client/mapping';
import { errors } from '../error';
import { announcement } from '../format/announce';
import { askBlocks, askText } from '../format/ask';
import { footer } from '../format/markup';
import { declinedText, endedText, questionText, updateText } from '../format/question';
import { mentions, type Accounts, type SlackAccess } from './people';
import { channelPattern, placeOf, threadOf, type Channels, type SlackNotice } from './thread';

/** What posting needs: the token, the fetcher and the mount's channels. */
export interface SlackContext extends SlackAccess {
  readonly options: Channels;
}

/** The event type of the metadata every Edgar post carries, with its operation id. */
export const eventType = 'edgar_notice';

const operation = 'chat.postMessage';

const askPeopleLimit = 20;

const Posted = z.object({
  channel: z.string().regex(channelPattern),
  ts: z.string().regex(/^[0-9]{10}\.[0-9]{6}$/),
});

/**
 * Writes a notice's text, looking up the person it mentions, and at most the first twenty people of an ask; asking again of nobody Slack knows is a typed nothing to post, and a lookup that failed for now fails the post.
 * @param notice The notice.
 * @param people The mount's accounts.
 * @param signal Cancels the lookup.
 * @returns The text, `error_slack_nobody_to_ask`, or the failed lookup.
 */
export async function textOf(
  notice: SlackNotice,
  people: Accounts,
  signal: AbortSignal,
): Promise<Result<string, ProviderError>> {
  switch (notice.kind) {
    case 'pulls_ready':
    case 'review_done': {
      const mention = await people.mention(notice.behalf?.email, signal);
      return mention.ok ? ok(announcement(notice, mention.value)) : mention;
    }
    case 'question':
      return ok(questionText(notice.card, notice.question, notice.context));
    case 'declined':
      return ok(declinedText(notice.card, notice.reason));
    case 'ended':
      return ok(endedText(notice.card, notice.text, notice.context?.run, notice.link));
    case 'ask': {
      const asked = notice.people.slice(0, askPeopleLimit);
      const ids = await mentions(
        people,
        asked.map((person) => person.email),
        signal,
      );
      if (!ids.ok) return ids;
      const named = asked.map((person, index) => [person, ids.value[index]] as const);
      return ok(askText(notice.card, notice.question, named, notice.context));
    }
    case 'question_update': {
      const update = notice.update;
      const email =
        update.kind === 'asked_again' || update.kind === 'answered' || update.kind === 'taken'
          ? update.by?.email
          : undefined;
      const mention = await people.mention(email, signal);
      if (!mention.ok) return mention;
      const text = updateText(update, mention.value, notice.context?.run);
      if (text !== undefined) return ok(text);
      const found = problem(errors, 'error_slack_nobody_to_ask');
      return err(notSent(found, { operation, target: notice.thread, read: false }));
    }
    default:
      notice satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * The pull requests a notice's own text already shows: an announcement's list, and a question's bullets.
 * @param notice The notice.
 * @returns The pull requests shown.
 */
function shownPulls(notice: Notice): readonly NoticePull[] {
  if (notice.kind === 'pulls_ready' || notice.kind === 'review_done') return notice.pulls;
  if (notice.kind === 'question' || notice.kind === 'ask') return notice.context?.pulls ?? [];
  return [];
}

/**
 * Posts a notice once, unfurling nothing and carrying its operation id in the message metadata; a notice about EDGAR's own health is never posted and answers as if it were, so a retry never posts it either.
 * @param context The token, the fetcher and the channels.
 * @param people The mount's accounts.
 * @param delivery The notice and its operation id.
 * @param signal Cancels the post.
 * @returns The thread its updates go under: the new message's, the question's for an update, or the operation id for a health notice.
 */
export async function post(
  context: SlackContext,
  people: Accounts,
  delivery: NoticeDelivery,
  signal: AbortSignal,
): Promise<Result<{ readonly thread: string }, ProviderError>> {
  if (delivery.notice.kind === 'health') return ok({ thread: delivery.operationId });
  const place = placeOf(delivery.notice, context.options, operation);
  if (!place.ok) return place;
  const written = await textOf(delivery.notice, people, signal);
  if (!written.ok) return written;
  const last = footer(delivery.notice.context, shownPulls(delivery.notice));
  const text = last === '' ? written.value : `${written.value}\n${last}`;
  const { channel, parent } = place.value;
  const body = {
    channel,
    text,
    ...(delivery.notice.kind === 'ask' ? { blocks: askBlocks(text, delivery.notice.ask) } : {}),
    ...(parent === undefined ? {} : { thread_ts: parent }),
    unfurl_links: false,
    unfurl_media: false,
    metadata: { event_type: eventType, event_payload: { op: delivery.operationId } },
  };
  const token = context.environment.SLACK_BOT_TOKEN;
  const request = { method: operation, body, target: channel, token, fetch: context.fetch };
  const answer = await slack(request, signal);
  if (!answer.ok) return answer;
  if (parent !== undefined) return ok({ thread: threadOf(channel, parent) });
  const posted = Posted.safeParse(answer.value);
  if (!posted.success) {
    return err(badAnswer({ operation, target: channel, read: false }, posted.error.issues));
  }
  return ok({ thread: threadOf(posted.data.channel, posted.data.ts) });
}
