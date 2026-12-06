import {
  memberId,
  notifyDefaults,
  ok,
  type CallFailure,
  type LinkedChatAccounts,
  type MemberId,
  type Notice,
  type NoticePerson,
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
 * Finds the one channel a reply to one person's own request reaches the person who asked for its run on: chat when they hear its event in chat and linked an account there, else email, which the email extension sends to its own list or to the address they signed in with, as long as they hear its event somewhere; a run nobody asked for, a person who left, and one who turned the event off on both channels get nothing.
 * @param reader The caller's transaction.
 * @param run The run.
 * @param event The event whose choices the notice follows.
 * @returns The person and the channel, or undefined for nobody.
 */
export async function personalRoute(
  reader: Database,
  run: RunId,
  event: NotifyEvent,
): Promise<{ readonly member: MemberId; readonly channel: NotifyChannel } | undefined> {
  const row = await reader
    .selectFrom('runs')
    .innerJoin('members', 'members.id', 'runs.requested_by')
    .select(['members.id', 'members.chat_user'])
    .where('runs.id', '=', run)
    .where('members.archived_at', 'is', null)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  const member = memberId.parse(row.id);
  const chosen = (await choicesOf(reader, [member])).get(member)?.[event];
  if (chosen === undefined || (!chosen.chat && !chosen.email)) return undefined;
  return { member, channel: chosen.chat && row.chat_user !== null ? 'chat' : 'email' };
}

/**
 * Finds the person who started a run, when a notice of it goes to them in chat: the run has one, they chose to hear its event there and they linked their account; a run nobody asked for, such as one a scanner filed, has none.
 * @param database The typed database.
 * @param run The run the notice belongs to, if any.
 * @param event The event whose choices the notice follows.
 * @returns Where they hear it, undefined for nobody, or the database failure.
 */
export async function askerOf(
  database: Database,
  run: RunId | null,
  event: NotifyEvent,
): Promise<Result<NoticeRecipient | undefined, CallFailure>> {
  if (run === null) return ok(undefined);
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

/**
 * Finds the member a run is on behalf of, so it uses their own keys: the first of the requester's granted emails that a member who is not archived signed in with.
 * @param reader The caller's transaction.
 * @param emails The requester's granted emails, best first, lowercase as grants and members hold them.
 * @returns The member, or null for nobody.
 */
export async function requesterOf(
  reader: Database,
  emails: readonly string[],
): Promise<MemberId | null> {
  if (emails.length === 0) return null;
  const rows = await reader
    .selectFrom('members')
    .select(['id', 'email'])
    .where('email', 'in', emails)
    .where('archived_at', 'is', null)
    .execute();
  const found = emails.flatMap((email) => rows.filter((row) => row.email === email));
  return found[0] === undefined ? null : memberId.parse(found[0].id);
}

/**
 * Rewrites each person a notice names; a notice that names nobody is kept as it is.
 * @param notice The notice.
 * @param change Rewrites one person.
 * @returns The notice with each person rewritten.
 */
function eachPerson(notice: Notice, change: (person: NoticePerson) => NoticePerson): Notice {
  switch (notice.kind) {
    case 'pulls_ready':
    case 'review_done':
      return notice.behalf === undefined ? notice : { ...notice, behalf: change(notice.behalf) };
    case 'ask':
      return {
        ...notice,
        people: notice.people.map(change),
        ...(notice.again === undefined ? {} : { again: change(notice.again) }),
      };
    case 'question_update': {
      const { update } = notice;
      if (update.kind === 'ended' || update.by === undefined) return notice;
      return { ...notice, update: { ...update, by: change(update.by) } };
    }
    case 'question':
    case 'declined':
    case 'ended':
    case 'health':
      return notice;
    default:
      notice satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Lowercases an address as members hold it.
 * @param email The address, if any.
 * @returns The address, or empty for none.
 */
function lowered(email: string | undefined): string {
  return email?.trim().toLowerCase() ?? '';
}

/**
 * Reads the chat account each of some people linked, by the address they signed in with; one who left the workspace counts as none.
 * @param reader The typed database.
 * @param emails The addresses, lowercase.
 * @returns The chat accounts by address, only of those who linked one.
 */
async function linkedOf(
  reader: Database,
  emails: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (emails.length === 0) return new Map();
  const rows = await reader
    .selectFrom('members')
    .select(['email', 'chat_user'])
    .where('email', 'in', emails)
    .where('archived_at', 'is', null)
    .execute();
  return new Map(
    rows.flatMap((row) => (row.chat_user === null ? [] : [[row.email, row.chat_user]])),
  );
}

/**
 * Builds how a chat channel asks which chat account each person linked now, so a reminder follows a later link or unlink.
 * @param database The typed database.
 * @returns The lookup.
 */
export function linkedChatAccounts(database: Database): LinkedChatAccounts {
  return (emails) =>
    read(database, (reader) => linkedOf(reader, [...new Set(emails.map(lowered))]));
}

/**
 * Names each person a notice names the way every chat notice finds them: with the chat account linked by the member who signed in with the person's own address, never another member's, so the chat extension mentions it first, then the account the address finds, and shows the name otherwise.
 * @param database The typed database.
 * @param notice The notice.
 * @returns The notice with its people's linked accounts, or the database failure.
 */
export async function chatPeopleOf(
  database: Database,
  notice: Notice,
): Promise<Result<Notice, CallFailure>> {
  const given = new Set<string>();
  eachPerson(notice, (person) => {
    if (lowered(person.email) !== '') given.add(lowered(person.email));
    return person;
  });
  const found = await read(database, (reader) => linkedOf(reader, [...given]));
  if (!found.ok) return found;
  return ok(
    eachPerson(notice, (person) => {
      const chatUser = found.value.get(lowered(person.email));
      return chatUser === undefined ? person : { ...person, chatUser };
    }),
  );
}
