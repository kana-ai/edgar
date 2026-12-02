import {
  memberId,
  notifyDefaults,
  ok,
  type CallFailure,
  type MemberId,
  type Notice,
  type NoticeRecipient,
  type NotifyChannel,
  type NotifyChoices,
  type NotifyEvent,
  type Result,
  type RunId,
} from '@edgar/core';
import { read, type Database } from '@edgar/database';

/** A stored choice of one event and channel. */
interface ChoiceRow {
  readonly member_id: string;
  readonly event: string;
  readonly channel: string;
  readonly enabled: boolean;
}

/** The event each notice a run's own person may be sent instead of a channel counts as, for what they chose to hear. */
const askerEvents: Partial<Readonly<Record<Notice['kind'], NotifyEvent>>> = {
  question: 'waiting',
  ask: 'waiting',
  declined: 'failed',
  ended: 'failed',
};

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
    chat: pick(event, 'chat'),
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
 * Reads where a person hears notices: the chat account they linked and the address they signed in with; none for a person who left the workspace.
 * @param database The typed database.
 * @param member The person.
 * @returns The recipient, undefined when they are gone, or the database failure.
 */
export async function recipientOf(
  database: Database,
  member: MemberId,
): Promise<Result<NoticeRecipient | undefined, CallFailure>> {
  const row = await read(database, (reader) =>
    reader
      .selectFrom('members')
      .select(['email', 'chat_user'])
      .where('id', '=', member)
      .where('archived_at', 'is', null)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  return ok(
    row.value === undefined
      ? undefined
      : { email: row.value.email, chatUser: row.value.chat_user ?? undefined },
  );
}

/**
 * Finds the person who started a run, when a notice of it goes to them in chat: the run has one, they chose to hear its event there and they linked their account; a run nobody asked for, such as one a scanner filed, has none.
 * @param database The typed database.
 * @param run The run the notice belongs to, if any.
 * @param kind The kind of the notice.
 * @returns Where they hear it, undefined when the notice goes where the notifier posts, or the database failure.
 */
export async function askerOf(
  database: Database,
  run: RunId | null,
  kind: Notice['kind'],
): Promise<Result<NoticeRecipient | undefined, CallFailure>> {
  const event = askerEvents[kind];
  if (event === undefined || run === null) return ok(undefined);
  const found = await read(database, async (reader) => {
    const row = await reader
      .selectFrom('runs')
      .select('requested_by')
      .where('id', '=', run)
      .executeTakeFirst();
    const asker = memberId.safeParse(row?.requested_by);
    if (!asker.success) return undefined;
    const choices = await choicesOf(reader, [asker.data]);
    return choices.get(asker.data)?.[event].chat === true ? asker.data : undefined;
  });
  if (!found.ok) return found;
  if (found.value === undefined) return ok(undefined);
  const recipient = await recipientOf(database, found.value);
  if (!recipient.ok) return recipient;
  return ok(recipient.value?.chatUser === undefined ? undefined : recipient.value);
}
