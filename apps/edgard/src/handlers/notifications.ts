import type { OutputOf } from '@edgar/contracts';
import {
  err,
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
import { choicesOf } from '@edgar/engine';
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
  'This is a test from EDGAR. The notices you choose in Settings › Notifications reach this address.';

/** The direct message that confirms a Slack link. */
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
 * Reads where a person hears notices and what they chose for each event, every choice they never changed at its default.
 * @param database The database.
 * @param member The person.
 * @returns Their notifications, or the database failure; a person who left has none.
 */
async function shownOf(database: Database, member: MemberId): Promise<Result<Shown, Problem>> {
  const found = await read(database, async (reader) => {
    const row = await reader
      .selectFrom('members')
      .select(['email', 'slack_handle'])
      .where('id', '=', member)
      .executeTakeFirst();
    const choices = await choicesOf(reader, [member]);
    return { row, when: choices.get(member) };
  });
  if (!found.ok) return found;
  const { row, when } = found.value;
  if (row === undefined || when === undefined)
    return err(problem(errors, 'error_account_member_only'));
  const slack: Shown['slack'] =
    row.slack_handle === null ? { linked: false } : { linked: true, handle: row.slack_handle };
  return ok({ slack, email: row.email, when });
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
 * Builds the handler that answers the caller's own notifications: their linked Slack handle, their sign-in address and their choices.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createAccountNotifications(
  dependencies: Pick<NotificationsDependencies, 'database'>,
): Handler<'accountNotifications'> {
  return async (_input, context) => {
    const member = askerOf(context);
    return member.ok ? shownOf(dependencies.database, member.value) : member;
  };
}

/**
 * Builds the handler that turns one event on or off in one place for the caller only, then answers their notifications.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createAccountNotificationsWhen(
  dependencies: Pick<NotificationsDependencies, 'database'>,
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
    return stored.ok ? shownOf(dependencies.database, member.value) : stored;
  };
}

/**
 * Builds the handler that links the caller's Slack account: Slack looks up the address they signed in with, the account it finds gets one direct message straight through the Slack sender, not through the outbox, and only once Slack took it is the account kept on their member row only.
 * @param dependencies The database and the personal senders.
 * @returns The handler; no Slack account with that address is not found, and no Slack sender, a failed lookup or a refused message is unavailable.
 */
export function createAccountSlackLink(
  dependencies: NotificationsDependencies,
): Handler<'accountSlackLink'> {
  const { database } = dependencies;
  const sender = senderOf(dependencies.senders, 'slack');
  const lookup = sender?.lookup;
  return async (_input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    if (sender === undefined || lookup === undefined) {
      const reason = 'no Slack extension is mounted';
      return err(problem(errors, 'error_notifier_unavailable', { reason }));
    }
    const shown = await shownOf(database, member.value);
    if (!shown.ok) return shown;
    const email = shown.value.email;
    const found = await lookup(email, context.signal);
    if (!found.ok)
      return err(problem(errors, 'error_notifier_unavailable', { reason: found.error.code }));
    if (found.value === undefined)
      return err(problem(errors, 'error_slack_user_not_found', { email }));
    const account = found.value;
    const notice: Notice = { kind: 'health', state: 'test', summary: linkedSummary };
    const delivery = { operationId: `link:${member.value}:${crypto.randomUUID()}`, notice };
    const to = { slackUser: account.user, email };
    const sent = await sender.send(delivery, to, context.signal);
    if (!sent.ok)
      return err(problem(errors, 'error_notifier_unavailable', { reason: sent.error.code }));
    const linked = await transaction(database, async (open) => {
      await open
        .updateTable('members')
        .set({ slack_user: account.user, slack_handle: account.handle })
        .where('id', '=', member.value)
        .execute();
      return ok(undefined);
    });
    return linked.ok ? shownOf(database, member.value) : linked;
  };
}

/**
 * Builds the handler that unlinks the caller's Slack account from their member row only; their Slack choices are kept for a later link.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createAccountSlackUnlink(
  dependencies: Pick<NotificationsDependencies, 'database'>,
): Handler<'accountSlackUnlink'> {
  const { database } = dependencies;
  return async (_input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    const unlinked = await transaction(database, async (open) => {
      await open
        .updateTable('members')
        .set({ slack_user: null, slack_handle: null })
        .where('id', '=', member.value)
        .execute();
      return ok(undefined);
    });
    return unlinked.ok ? shownOf(database, member.value) : unlinked;
  };
}

/**
 * Builds the handler that sends the caller a test email at the address they signed in with, straight through the email sender and not through the outbox, so it is sent once or refused now.
 * shortcut: only the member rate limit bounds how often a person mails themselves; add a cooldown if anyone abuses it.
 * @param dependencies The database and the personal senders.
 * @returns The handler; no email sender, or a send it refused, is unavailable.
 */
export function createAccountNotificationsTest(
  dependencies: NotificationsDependencies,
): Handler<'accountNotificationsTest'> {
  const { database } = dependencies;
  const sender = senderOf(dependencies.senders, 'email');
  return async (_input, context) => {
    const member = askerOf(context);
    if (!member.ok) return member;
    if (sender === undefined) {
      const reason = 'no email extension is mounted';
      return err(problem(errors, 'error_email_unavailable', { reason }));
    }
    const shown = await shownOf(database, member.value);
    if (!shown.ok) return shown;
    const email = shown.value.email;
    const notice: Notice = { kind: 'health', state: 'test', summary: testSummary };
    const delivery = { operationId: `test:${member.value}:${crypto.randomUUID()}`, notice };
    const sent = await sender.send(delivery, { slackUser: undefined, email }, context.signal);
    if (!sent.ok)
      return err(problem(errors, 'error_email_unavailable', { reason: sent.error.code }));
    return ok({ sentTo: email });
  };
}
