import {
  memberId,
  ok,
  notifyChannels,
  type MemberId,
  type NotifyChannel,
  type NotifyEvent,
  type CallFailure,
  type Notifier,
  type PersonalSender,
  type Result,
  type RunId,
} from '@edgar/core';
import { read, type Database, type DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import { deliveryRetryPolicy } from '../budget/budget';
import {
  deliveryFrom,
  notifierSubscriber,
  postsToPeople,
  queuedOf,
  type QueuedNotice,
  type RunPage,
} from './notify';
import { enqueue, type OutboxMessage, type OutboxSent } from './outbox';
import { outward } from './owe';
import { choicesOf, recipientOf } from './people';
import { sameTurn } from './turn';

/** A person's outbox subscriber: the member and the channel a notice reaches them on. */
const personPattern = /^person:([^:]+):(chat|email)$/;

/**
 * The outbox subscriber of one person on one channel, so each person's notices are retried and kept apart from everyone else's.
 * @param member The person.
 * @param channel Where the notice reaches them.
 * @returns The subscriber, as person:<member id>:<channel>.
 */
export function personalSubscriber(member: MemberId, channel: NotifyChannel): string {
  return `person:${member}:${channel}`;
}

/**
 * Reads the person and the channel a person's outbox subscriber names.
 * @param subscriber The subscriber.
 * @returns The person and the channel, or undefined for any other subscriber.
 */
export function personOf(
  subscriber: string,
): { readonly member: MemberId; readonly channel: NotifyChannel } | undefined {
  const match = personPattern.exec(subscriber);
  const member = memberId.safeParse(match?.[1]);
  const channel = z.enum(notifyChannels).safeParse(match?.[2]);
  return member.success && channel.success
    ? { member: member.data, channel: channel.data }
    : undefined;
}

/**
 * Queues a notice for each of some people on each channel they chose for its event, or on the one channel the caller already picked from those choices, in the transaction of the fact behind it, with every key shape redacted; a repeat of the same dedupe key is kept once per person and channel.
 * @param open The caller's transaction.
 * @param queued The run it belongs to, the event it is, its dedupe key, the notice, the people it is for, and the one channel, when the caller picked it.
 * @returns Once every row is stored.
 */
export async function enqueuePersonal(
  open: DatabaseTransaction,
  queued: {
    readonly runId: RunId | null;
    readonly event: NotifyEvent;
    readonly dedupeKey: string;
    readonly notice: QueuedNotice;
    readonly people: readonly MemberId[];
    readonly channel?: NotifyChannel;
  },
): Promise<void> {
  const choices = await choicesOf(open, [...new Set(queued.people)]);
  const payload = outward(z.json().parse(JSON.parse(JSON.stringify(queued.notice))));
  for (const [member, chosen] of choices)
    for (const channel of notifyChannels)
      if (queued.channel === undefined ? chosen[queued.event][channel] : queued.channel === channel)
        await enqueue(open, {
          subscriber: personalSubscriber(member, channel),
          runId: queued.runId,
          dedupeKey: queued.dedupeKey,
          payload,
          maxAttempts: deliveryRetryPolicy.attempts,
        });
}

/** The part of a run's notice that tells how it ended: its kind, and for an update of its thread, whether it says why. */
const Ending = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['ended', 'declined']) }),
  z.object({
    kind: z.literal('question_update'),
    update: z.object({ kind: z.literal('ended'), said: z.string() }),
  }),
]);

/**
 * Says whether the first notifier already tells the person what their chat notice says, so it is not sent to them twice: the same question, or how their run ended, unless a person sent it back in between, in the conversation that holds its question.
 * @param database The typed database.
 * @param notifier The first notifier, if one is mounted.
 * @param message The claimed row of their chat notice.
 * @param notice Their notice.
 * @returns Whether it is told already, or the database failure.
 */
async function toldByNotifier(
  database: Database,
  notifier: Notifier | undefined,
  message: OutboxMessage,
  notice: QueuedNotice,
): Promise<Result<boolean, CallFailure>> {
  const { runId } = message;
  const ended = notice.kind === 'ended' && notice.outcome !== 'finished';
  if (runId === null || !postsToPeople(notifier) || (notice.kind !== 'question' && !ended))
    return ok(false);
  const found = await read(database, (reader) =>
    reader
      .selectFrom('outbox')
      .select(['dedupe_key', 'payload', 'thread', sameTurn(runId, message.id).as('current')])
      .where('run_id', '=', runId)
      .where('subscriber', '=', notifierSubscriber)
      .where('status', '<>', 'dead')
      .execute(),
  );
  if (!found.ok) return found;
  const rows = found.value;
  const inConversation = rows.some(
    (row) => row.thread !== null && notifier?.personal?.holds?.(row.thread) === true,
  );
  if (!ended) {
    const same = rows.find((row) => row.dedupe_key === message.dedupeKey);
    const own = z.object({ kind: z.literal('question') }).safeParse(same?.payload).success;
    return ok(same !== undefined && (own || inConversation));
  }
  return ok(
    rows.some((row) => {
      const ending = Ending.safeParse(row.payload);
      return (
        row.current && ending.success && (ending.data.kind !== 'question_update' || inConversation)
      );
    }),
  );
}

/**
 * Delivers one person's notice once on its channel: it is skipped when no notifier serves the channel, the person left, a chat notice finds no linked account, or the first notifier already tells them the same; a retried row first asks the sender whether it already went out, when the sender can tell.
 * @param database The typed database.
 * @param senders The personal senders of the mounted notifiers.
 * @param message The claimed outbox message, whose id is the operation id.
 * @param signal Cancels the call.
 * @param runPage Links the message's run to its page in the web console.
 * @param first The first notifier, whose notices go to the person who started a run when it can post to one.
 * @returns Nothing once sent or skipped, or the failure.
 */
export async function deliverPersonal(
  database: Database,
  senders: readonly PersonalSender[],
  message: OutboxMessage,
  signal: AbortSignal,
  runPage: RunPage = () => undefined,
  first?: Notifier,
): Promise<Result<OutboxSent, CallFailure>> {
  const person = personOf(message.subscriber);
  const sender = senders.find((each) => each.channel === person?.channel);
  if (person === undefined || sender === undefined) return ok('skipped');
  const to = await recipientOf(database, person.member);
  if (!to.ok) return to;
  if (to.value === undefined || (person.channel === 'chat' && to.value.chatUser === undefined))
    return ok('skipped');
  const queued = queuedOf(message);
  if (!queued.ok) return queued;
  if (person.channel === 'chat') {
    const told = await toldByNotifier(database, first, message, queued.value);
    if (!told.ok) return told;
    if (told.value) return ok('skipped');
  }
  const delivery = await deliveryFrom(database, message, queued.value, runPage);
  if (!delivery.ok) return delivery;
  if (message.attempts > 1 && sender.find !== undefined) {
    const found = await sender.find(delivery.value, signal);
    if (!found.ok) return found;
    if (found.value) return ok(undefined);
  }
  return sender.send(delivery.value, to.value, signal);
}
