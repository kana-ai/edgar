import {
  memberId,
  notifyChannels,
  notifyDefaults,
  type MemberId,
  type NotifyChannel,
  type NotifyChoices,
  type NotifyEvent,
  type RunId,
} from '@edgar/core';
import type { Database, DatabaseTransaction } from '@edgar/database';
import { z } from 'zod';
import { deliveryRetryPolicy } from '../budget/budget';
import type { QueuedNotice } from './notify';
import { enqueue } from './outbox';
import { outward } from './owe';

/** A person's outbox subscriber: the member and the channel a notice reaches them on. */
const personPattern = /^person:([^:]+):(slack|email)$/;

/** A stored choice of one event and channel. */
interface ChoiceRow {
  readonly member_id: string;
  readonly event: string;
  readonly channel: string;
  readonly enabled: boolean;
}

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
 * Builds one person's choices from the rows they changed, every other event and channel keeping its default.
 * @param rows The person's stored choices.
 * @returns The choices.
 */
function choicesFrom(rows: readonly ChoiceRow[]): NotifyChoices {
  const pick = (event: NotifyEvent, channel: NotifyChannel) =>
    rows.find((row) => row.event === event && row.channel === channel)?.enabled ??
    notifyDefaults[event][channel];
  const both = (event: NotifyEvent) => ({
    slack: pick(event, 'slack'),
    email: pick(event, 'email'),
  });
  return {
    waiting: both('waiting'),
    finished: both('finished'),
    failed: both('failed'),
    keyRefused: both('keyRefused'),
    dailySummary: both('dailySummary'),
  };
}

/**
 * Reads what each of some people chose to hear and where; a person who left the workspace, or never signed in, has none.
 * @param reader The typed database or the caller's transaction.
 * @param members The people.
 * @returns Each current person's choices, by member id.
 */
export async function choicesOf(
  reader: Database,
  members: readonly MemberId[],
): Promise<ReadonlyMap<MemberId, NotifyChoices>> {
  if (members.length === 0) return new Map();
  const found = await reader
    .selectFrom('members')
    .select('id')
    .where('id', 'in', members)
    .where('archived_at', 'is', null)
    .execute();
  const rows = await reader
    .selectFrom('member_notifications')
    .select(['member_id', 'event', 'channel', 'enabled'])
    .where('member_id', 'in', members)
    .execute();
  return new Map(
    found.map((row) => [
      memberId.parse(row.id),
      choicesFrom(rows.filter((choice) => choice.member_id === row.id)),
    ]),
  );
}

/**
 * Queues a notice for each of some people on each channel they chose for its event, in the transaction of the fact behind it, with every key shape redacted; a repeat of the same dedupe key is kept once per person and channel.
 * @param open The caller's transaction.
 * @param queued The run it belongs to, the event it is, its dedupe key, the notice and the people it is for.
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
  },
): Promise<void> {
  const choices = await choicesOf(open, [...new Set(queued.people)]);
  const payload = outward(z.json().parse(JSON.parse(JSON.stringify(queued.notice))));
  for (const [member, chosen] of choices)
    for (const channel of notifyChannels)
      if (chosen[queued.event][channel])
        await enqueue(open, {
          subscriber: personalSubscriber(member, channel),
          runId: queued.runId,
          dedupeKey: queued.dedupeKey,
          payload,
          maxAttempts: deliveryRetryPolicy.attempts,
        });
}
