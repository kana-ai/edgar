import type { OutputOf } from '@edgar/contracts';
import {
  err,
  memberId,
  ok,
  problem,
  type MemberId,
  type Notice,
  type NotifyChannel,
  type PersonalSender,
  type Problem,
  type Result,
} from '@edgar/core';
import { read, transaction, type Database } from '@edgar/database';
import { choicesOf, recordAudit } from '@edgar/engine';
import { sql } from 'kysely';
import { errors } from '../error';
import type { Handler, HandlerContext } from '../http/pipeline';
import { memberOf } from './access';

/** What the notification handlers need: the database, and the personal senders of the mounted notifiers, in mount order. */
export interface NotificationsDependencies {
  readonly database: Database;
  readonly senders: readonly PersonalSender[];
}

/** A person's notification choices as the API answers them. */
type Shown = OutputOf<'accountNotifications'>;

/** The text of the test email. */
const testSummary =
  'This is a test from EDGAR. The email notices you choose in Settings › Notifications go where this test arrived.';

/** The direct message that confirms a chat link. */
const linkedSummary =
  'Linked. EDGAR will message you here about the runs you chose in Settings › Notifications.';

/**
 * Names the member who asks; the local socket speaks for nobody.
 * @param context Who asks.
 * @returns The member, or the refusal.
 */
function askerOf(context: HandlerContext): Result<MemberId, Problem> {
  const member = memberOf(context.scope);
  return member === undefined ? err(problem(errors, 'error_account_member_only')) : ok(member);
}

/**
 * Reads where a person hears notices, what they chose for each event, every choice they never changed at its default, and the review level they picked, with the name of the chat service when a chat extension is mounted.
 * @param dependencies The database and the personal senders.
 * @param member The person.
 * @returns Their notifications, or the database failure; a person who left has none.
 */
async function shownOf(
  dependencies: NotificationsDependencies,
  member: MemberId,
): Promise<Result<Shown, Problem>> {
  const { database } = dependencies;
  const found = await read(database, async (reader) => {
    const row = await reader
      .selectFrom('members')
      .select(['email', 'chat_handle', 'review_level'])
      .where('id', '=', member)
      .executeTakeFirst();
    const choices = await choicesOf(reader, [member]);
    return { row, when: choices.get(member) };
  });
  if (!found.ok) return found;
  const { row, when } = found.value;
  if (row === undefined || when === undefined)
    return err(problem(errors, 'error_account_member_only'));
  const chat: Shown['chat'] =
    row.chat_handle === null ? { linked: false } : { linked: true, handle: row.chat_handle };
  const chatService = senderOf(dependencies.senders, 'chat')?.service ?? null;
  return ok({ chat, chatService, email: row.email, when, reviewLevel: row.review_level });
}

/**
 * Finds the first mounted sender of a channel.
 * @param senders The personal senders.
 * @param channel The channel.
 * @returns The sender, or undefined when no mount sends on it.
 */
function senderOf(
  senders: readonly PersonalSender[],
  channel: NotifyChannel,
): PersonalSender | undefined {
  return senders.find((sender) => sender.channel === channel);
}

/**
 * Builds the handler that answers the caller's own notifications: their linked chat handle and the chat service's name, their sign-in address and their choices.
 * @param dependencies The database and the personal senders.
 * @returns The handler.
 */
export function createAccountNotifications(
  dependencies: NotificationsDependencies,
): Handler<'accountNotifications'> {
  return async (_input, context) => {
    const member = askerOf(context);
    return member.ok ? shownOf(dependencies, member.value) : member;
  };
}

/**
 * Builds the handler that turns one event on or off in one place for the caller only, then answers their notifications.
 * @param dependencies The database and the personal senders.
 * @returns The handler.
 */
export function createAccountNotificationsWhen(
  dependencies: NotificationsDependencies,
): Handler<'accountNotificationsWhen'> {
  return async (input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    const stored = await transaction(dependencies.database, async (open) => {
      await open
        .insertInto('member_notifications')
        .values({
          member_id: member.value,
          event: input.event,
          channel: input.channel,
          enabled: input.on,
        })
        .onConflict((conflict) =>
          conflict
            .columns(['member_id', 'event', 'channel'])
            .doUpdateSet({ enabled: input.on, updated_at: sql`now()` }),
        )
        .execute();
      return ok(undefined);
    });
    return stored.ok ? shownOf(dependencies, member.value) : stored;
  };
}

/**
 * Builds the handler that sets the caller's own review level, the one pr.review reads for pull requests they wrote, then answers their notifications.
 * @param dependencies The database and the personal senders.
 * @returns The handler.
 */
export function createAccountReviewLevel(
  dependencies: NotificationsDependencies,
): Handler<'accountReviewLevel'> {
  return async (input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    const stored = await transaction(dependencies.database, async (open) => {
      await open
        .updateTable('members')
        .set({ review_level: input.level })
        .where('id', '=', member.value)
        .execute();
      return ok(undefined);
    });
    return stored.ok ? shownOf(dependencies, member.value) : stored;
  };
}

/** A chat link to make: the member, the address they signed in with, the address the chat service is asked about, who links them, null for the server's own command line, and whether it is made without the direct message that confirms it. */
interface ChatLinkRequest {
  readonly member: MemberId;
  readonly email: string;
  readonly chatEmail: string;
  readonly actor: MemberId | null;
  readonly quiet: boolean;
}

/**
 * Links a member's chat account: the chat extension looks up the address it is given, the account it finds gets one direct message straight through the chat sender, not through the outbox, unless the link is quiet, and only once the chat service took it is the account kept on their member row, with an audit entry that says when it was quiet.
 * @param dependencies The database and the personal senders.
 * @param request The member, their addresses and who links them.
 * @param signal Cancels the lookup and the message.
 * @returns The handle they are known by; no chat account with that address is not found, and no chat sender, a failed lookup or a refused message is unavailable.
 */
async function linkChat(
  dependencies: NotificationsDependencies,
  request: ChatLinkRequest,
  signal: AbortSignal,
): Promise<Result<string, Problem>> {
  const sender = senderOf(dependencies.senders, 'chat');
  const service = sender?.service ?? 'Chat';
  const unavailable = (reason: string) =>
    err(problem(errors, 'error_notifier_unavailable', { service, reason }));
  const lookup = sender?.lookup;
  if (sender === undefined || lookup === undefined)
    return unavailable('no chat extension is mounted');
  const found = await lookup(request.chatEmail, signal);
  if (!found.ok) return unavailable(found.error.code);
  if (found.value === undefined)
    return err(problem(errors, 'error_chat_user_not_found', { service, email: request.chatEmail }));
  const account = found.value;
  if (!request.quiet) {
    const notice: Notice = { kind: 'health', state: 'test', summary: linkedSummary };
    const delivery = { operationId: `link:${request.member}:${crypto.randomUUID()}`, notice };
    const to = { chatUser: account.user, email: request.email };
    const sent = await sender.send(delivery, to, signal);
    if (!sent.ok) return unavailable(sent.error.code);
  }
  return transaction(dependencies.database, async (open) => {
    await open
      .updateTable('members')
      .set({ chat_user: account.user, chat_handle: account.handle })
      .where('id', '=', request.member)
      .execute();
    await recordAudit(open, {
      actor: request.actor,
      action: 'member.chat_linked',
      target: request.email,
      detail: {
        chatUser: account.user,
        chatEmail: request.chatEmail,
        handle: account.handle,
        ...(request.quiet ? { quiet: true } : {}),
      },
    });
    return ok(account.handle);
  });
}

/**
 * Builds the handler that links the caller's chat account by the address they signed in with, never another, so nobody can take over someone else's chat account; a different chat address is linked by an Admin. It then answers their notifications.
 * @param dependencies The database and the personal senders.
 * @returns The handler; no chat account with that address is not found, and no chat sender, a failed lookup or a refused message is unavailable.
 */
export function createAccountChatLink(
  dependencies: NotificationsDependencies,
): Handler<'accountChatLink'> {
  return async (_input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    const shown = await shownOf(dependencies, member.value);
    if (!shown.ok) return shown;
    const { email } = shown.value;
    const request = {
      member: member.value,
      email,
      chatEmail: email,
      actor: member.value,
      quiet: false,
    };
    const linked = await linkChat(dependencies, request, context.signal);
    return linked.ok ? shownOf(dependencies, member.value) : linked;
  };
}

/**
 * Builds the handler with which an Admin links a member's chat account by the address the chat service knows them by, for a person whose chat address is not the one they signed in with; a quiet link sends them no message.
 * @param dependencies The database and the personal senders.
 * @returns The handler; a member nobody signed in as, or no chat account with that address, is not found, and no chat sender, a failed lookup or a refused message is unavailable.
 */
export function createMemberChatLink(
  dependencies: NotificationsDependencies,
): Handler<'memberChatLink'> {
  return async (input, context) => {
    const found = await read(dependencies.database, (reader) =>
      reader
        .selectFrom('members')
        .select('id')
        .where('email', '=', input.email)
        .where('archived_at', 'is', null)
        .executeTakeFirst(),
    );
    if (!found.ok) return found;
    const member = memberId.safeParse(found.value?.id);
    if (!member.success)
      return err(problem(errors, 'error_member_not_found', { email: input.email }));
    const actor = memberOf(context.scope) ?? null;
    const { email, chatEmail } = input;
    const request = { member: member.data, email, chatEmail, actor, quiet: input.quiet === true };
    const linked = await linkChat(dependencies, request, context.signal);
    return linked.ok ? ok({ email: input.email, handle: linked.value }) : linked;
  };
}

/**
 * Builds the handler that unlinks the caller's chat account from their member row only; their chat choices are kept for a later link.
 * @param dependencies The database and the personal senders.
 * @returns The handler.
 */
export function createAccountChatUnlink(
  dependencies: NotificationsDependencies,
): Handler<'accountChatUnlink'> {
  const { database } = dependencies;
  return async (_input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    const unlinked = await transaction(database, async (open) => {
      await open
        .updateTable('members')
        .set({ chat_user: null, chat_handle: null })
        .where('id', '=', member.value)
        .execute();
      return ok(undefined);
    });
    return unlinked.ok ? shownOf(dependencies, member.value) : unlinked;
  };
}

/**
 * Builds the handler that sends the caller a test email where their own email notices go, the email extension's list or the address they signed in with, straight through the email sender and not through the outbox, so it is sent once or refused now.
 * shortcut: only the member rate limit bounds how often a person mails themselves; add a cooldown if anyone abuses it.
 * @param dependencies The database and the personal senders.
 * @returns The handler, which answers where the mail went; no email sender, or a send it refused, is unavailable.
 */
export function createAccountNotificationsTest(
  dependencies: NotificationsDependencies,
): Handler<'accountNotificationsTest'> {
  const sender = senderOf(dependencies.senders, 'email');
  return async (_input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    if (sender === undefined) {
      const reason = 'no email extension is mounted';
      return err(problem(errors, 'error_email_unavailable', { reason }));
    }
    const shown = await shownOf(dependencies, member.value);
    if (!shown.ok) return shown;
    const email = shown.value.email;
    const notice: Notice = { kind: 'health', state: 'test', summary: testSummary };
    const delivery = { operationId: `test:${member.value}:${crypto.randomUUID()}`, notice };
    const sent = await sender.send(delivery, { chatUser: undefined, email }, context.signal);
    if (!sent.ok)
      return err(problem(errors, 'error_email_unavailable', { reason: sent.error.code }));
    return ok({ sentTo: sender.listed?.join(', ') ?? email });
  };
}
