import {
  err,
  ok,
  problem,
  type Logger,
  type NoticeDelivery,
  type NoticePerson,
  type ProviderError,
  type QuestionUpdate,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import { slack } from '../client/api';
import { badAnswer, notSent } from '../client/mapping';
import { errors } from '../error';
import { announcement } from '../format/announce';
import { askBlocks, askText } from '../format/ask';
import { noticeLabels, questionText, updateText } from '../format/question';
import { chatAccountOf, mentions, type Accounts, type SlackAccess } from './people';
import { conversationPattern, placeOf, threadOf, type Channels, type SlackNotice } from './thread';

/** What posting needs: the token, the fetcher, the mount's channels and, when the host gives one, its logger. */
export interface SlackContext extends SlackAccess {
  readonly options: Channels;
  readonly log?: Logger;
}

/** The event type of the metadata every Edgar post carries, with its operation id. */
export const eventType = 'edgar_notice';

const operation = 'chat.postMessage';

const askPeopleLimit = 20;

const Posted = z.object({
  channel: z.string().regex(conversationPattern),
  ts: z.string().regex(/^[0-9]{10}\.[0-9]{6}$/),
});

/**
 * Logs one warning for each person a notice names whose Slack account is nobody, since the notice then shows their bare name, so each degraded post is in the logs.
 * @param log The mount's logger, if the host gives one.
 * @param kind The notice's kind.
 * @param named Each person the notice names, with their Slack user id when one was found.
 */
function warnUnnamed(
  log: Logger | undefined,
  kind: SlackNotice['kind'],
  named: readonly (readonly [NoticePerson | undefined, string | undefined])[],
): void {
  for (const [person, id] of named) {
    if (person !== undefined && id === undefined)
      log?.warn('slack notice names a person with no chat account', {
        email: person.email ?? null,
        kind,
      });
  }
}

/**
 * Writes what became of a question, looking up the person asked again; asking again of nobody Slack knows is a typed nothing to post, and asking again of a person shown by name only is logged.
 * @param update What became of the question.
 * @param thread The thread it is said in, if known.
 * @param people The mount's accounts.
 * @param signal Cancels the lookup.
 * @param said The notice's kind and the mount's logger, if the host gives one.
 * @param said.kind The notice's kind.
 * @param said.log The mount's logger.
 * @returns The text, `error_slack_nobody_to_ask`, or the failed lookup.
 */
async function updateOf(
  update: QuestionUpdate,
  thread: string | undefined,
  people: Accounts,
  signal: AbortSignal,
  said: { readonly kind: SlackNotice['kind']; readonly log: Logger | undefined },
): Promise<Result<string, ProviderError>> {
  const person = update.kind === 'asked_again' ? update.by : undefined;
  const mention = await chatAccountOf(people, person, signal);
  if (!mention.ok) return mention;
  const text = updateText(update, mention.value);
  if (text !== undefined) {
    warnUnnamed(said.log, said.kind, [[person, mention.value]]);
    return ok(text);
  }
  const found = problem(errors, 'error_slack_nobody_to_ask');
  return err(notSent(found, { operation, target: thread, read: false }));
}

/**
 * Writes an ask's text: one that asks again says so in one line naming whoever answered last, and a first ask tags at most the first twenty people it is for in the line that asks.
 * @param notice The ask.
 * @param people The mount's accounts.
 * @param signal Cancels the lookups.
 * @param log Where a person shown by name only is logged.
 * @returns The text, `error_slack_nobody_to_ask`, or the failed lookup.
 */
async function askOf(
  notice: Extract<SlackNotice, { readonly kind: 'ask' }>,
  people: Accounts,
  signal: AbortSignal,
  log: Logger | undefined,
): Promise<Result<string, ProviderError>> {
  const { again, question, brief } = notice;
  if (again !== undefined) {
    const update: QuestionUpdate = { kind: 'asked_again', question, brief, by: again };
    return updateOf(update, notice.thread, people, signal, { kind: notice.kind, log });
  }
  const asked = notice.people.slice(0, askPeopleLimit);
  const ids = await mentions(people, asked, signal);
  if (!ids.ok) return ids;
  const named = asked.map((person, index): readonly [NoticePerson, string | undefined] => [
    person,
    ids.value[index],
  ]);
  warnUnnamed(log, notice.kind, named);
  return ok(askText(notice.card, brief, question, named));
}

/**
 * Writes a notice's text, looking up the person it mentions; asking again of nobody Slack knows is a typed nothing to post, a lookup that failed for now fails the post, and a person shown by name only is logged.
 * @param notice The notice.
 * @param people The mount's accounts.
 * @param signal Cancels the lookup.
 * @param log The mount's logger, if the host gives one.
 * @returns The text, `error_slack_nobody_to_ask`, or the failed lookup.
 */
export async function textOf(
  notice: SlackNotice,
  people: Accounts,
  signal: AbortSignal,
  log: Logger | undefined,
): Promise<Result<string, ProviderError>> {
  switch (notice.kind) {
    case 'pulls_ready':
    case 'review_done': {
      const mention = await chatAccountOf(people, notice.behalf, signal);
      if (!mention.ok) return mention;
      warnUnnamed(log, notice.kind, [[notice.behalf, mention.value]]);
      return ok(announcement(notice, mention.value));
    }
    case 'question':
      return ok(questionText(notice.card, notice.brief, notice.question));
    case 'declined':
      return ok(questionText(notice.card, notice.brief, notice.reason, noticeLabels.declined));
    case 'ended':
      return ok(questionText(notice.card, notice.brief, notice.text, noticeLabels[notice.outcome]));
    case 'ask':
      return askOf(notice, people, signal, log);
    case 'question_update':
      return updateOf(notice.update, notice.thread, people, signal, { kind: notice.kind, log });
    default:
      notice satisfies never;
      throw new Error('unreachable');
  }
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
  const place = placeOf(delivery.notice, context.options, operation, delivery.to?.chatUser);
  if (!place.ok) return place;
  const written = await textOf(delivery.notice, people, signal, context.log);
  if (!written.ok) return written;
  const text = written.value;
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
