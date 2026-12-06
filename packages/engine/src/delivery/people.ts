import {
  memberId,
  notifyDefaults,
  ok,
  type CallFailure,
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
 * Finds the one channel a reply to one person's own request reaches the person who asked for its run on: chat when they hear its event in chat and linked an account there, else email to the address they signed in with, as long as they hear its event somewhere; a run nobody asked for, a person who left, and one who turned the event off on both channels get nothing.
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

/** A member as a chat notice names them: the address they signed in with and the chat account they linked. */
interface ChatMember {
  readonly email: string;
  readonly chat_user: string | null;
}

/**
 * Rewrites each person a notice names, saying for each whether it is whoever the notice is on behalf of; a notice that names nobody is kept as it is.
 * @param notice The notice.
 * @param change Rewrites one person, told whether they are whoever the notice is on behalf of.
 * @returns The notice with each person rewritten.
 */
function eachPerson(
  notice: Notice,
  change: (person: NoticePerson, behalf: boolean) => NoticePerson,
): Notice {
  switch (notice.kind) {
    case 'pulls_ready':
    case 'review_done':
      return notice.behalf === undefined
        ? notice
        : { ...notice, behalf: change(notice.behalf, true) };
    case 'ask':
      return {
        ...notice,
        people: notice.people.map((person) => change(person, false)),
        ...(notice.again === undefined ? {} : { again: change(notice.again, false) }),
      };
    case 'question_update': {
      const { update } = notice;
      if (update.kind === 'ended' || update.by === undefined) return notice;
      return { ...notice, update: { ...update, by: change(update.by, false) } };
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
 * Adds to a person the chat account they linked and every address EDGAR knows for them, best first: the one they signed in with, then the one the notice gave.
 * @param person The person as the notice names them.
 * @param member Their member row, if one is known.
 * @returns The person, with the account and the addresses when there are any.
 */
function addressed(person: NoticePerson, member: ChatMember | undefined): NoticePerson {
  const given = person.email?.trim().toLowerCase() ?? '';
  const emails = [...new Set([member?.email ?? '', given])].filter((email) => email !== '');
  return {
    ...person,
    ...(member === undefined || member.chat_user === null ? {} : { chatUser: member.chat_user }),
    ...(emails.length === 0 ? {} : { emails }),
  };
}

/**
 * Reads the members a notice's people may be: the ones who signed in with an address it gives, and the person who asked for its run.
 * @param reader The typed database.
 * @param run The run the notice belongs to, if any.
 * @param emails The addresses the notice gives, lowercase.
 * @returns The members by address, and the person who asked for the run, if any.
 */
async function chatMembers(
  reader: Database,
  run: RunId | null,
  emails: readonly string[],
): Promise<{ readonly byEmail: ReadonlyMap<string, ChatMember>; readonly asker?: ChatMember }> {
  const rows =
    emails.length === 0
      ? []
      : await reader
          .selectFrom('members')
          .select(['email', 'chat_user'])
          .where('email', 'in', emails)
          .where('archived_at', 'is', null)
          .execute();
  const asker =
    run === null
      ? undefined
      : await reader
          .selectFrom('runs')
          .innerJoin('members', 'members.id', 'runs.requested_by')
          .select(['members.email', 'members.chat_user'])
          .where('runs.id', '=', run)
          .where('members.archived_at', 'is', null)
          .executeTakeFirst();
  const byEmail = new Map(rows.map((row) => [row.email, row]));
  return asker === undefined ? { byEmail } : { byEmail, asker };
}

/**
 * Names each person a notice names the way every chat notice finds them: the member who signed in with the address the notice gives, or for whoever the notice is on behalf of the person who asked for its run, adds the chat account they linked and every address EDGAR knows for them, so the chat extension mentions the linked account first, then the first account an address finds, and shows the name otherwise.
 * @param database The typed database.
 * @param run The run the notice belongs to, if any.
 * @param notice The notice.
 * @returns The notice with its people addressed, or the database failure.
 */
export async function chatPeopleOf(
  database: Database,
  run: RunId | null,
  notice: Notice,
): Promise<Result<Notice, CallFailure>> {
  const given = new Set<string>();
  eachPerson(notice, (person) => {
    const email = person.email?.trim().toLowerCase() ?? '';
    if (email !== '') given.add(email);
    return person;
  });
  const found = await read(database, (reader) => chatMembers(reader, run, [...given]));
  if (!found.ok) return found;
  const { byEmail, asker } = found.value;
  return ok(
    eachPerson(notice, (person, behalf) => {
      const own = byEmail.get(person.email?.trim().toLowerCase() ?? '');
      return addressed(person, own ?? (behalf ? asker : undefined));
    }),
  );
}
