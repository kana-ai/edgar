import { localScope } from '@edgar/access';
import { routes } from '@edgar/contracts';
import {
  err,
  memberId,
  notifyDefaults,
  ok,
  type NoticeDelivery,
  type NoticeRecipient,
  type PersonalAccount,
  type PersonalSender,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  createAccountNotifications,
  createAccountNotificationsTest,
  createAccountNotificationsWhen,
  createAccountReviewLevel,
  createAccountChatLink,
  createAccountChatUnlink,
  createMemberChatLink,
} from '../../src/handlers/notifications';
import { contextOf, unreachableDatabase } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;
const unreachable = unreachableDatabase();

afterAll(async () => {
  await unreachable.destroy();
  await fresh.drop();
});

const signal = new AbortController().signal;
const access = { default_role: 'viewer' } as const;

const slackDown: ProviderError = {
  code: 'error_slack_unavailable',
  kind: 'unavailable',
  message: 'Slack did not answer.',
  fix: 'Try again.',
  provider: 'slack',
  operation: 'users.lookupByEmail',
  target: undefined,
  retry: 'temporary',
  progress: 'not_sent',
  vendorCode: undefined,
  cause: undefined,
};

/**
 * Stores a member with a fresh address.
 * @param name The address's local part.
 * @returns The member's id and address.
 */
async function seedMember(name: string) {
  const email = `${name}-${crypto.randomUUID()}@example.com`;
  const row = await database
    .insertInto('members')
    .values({ identity: `subject-${email}`, email, display_name: name })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: memberId.parse(row.id), email };
}

/**
 * Opens the context of a stored member.
 * @param member The member.
 * @param member.id Their id.
 * @param member.email Their address.
 * @returns The handler context.
 */
function asMember(member: { readonly id: string; readonly email: string }) {
  return contextOf(member.email, access, memberId.parse(member.id));
}

/**
 * Builds a Slack sender whose lookup answers with a fixed result and whose send answers with another, and records the addresses it was asked about and what it sent.
 * @param found The lookup's answer.
 * @param answer The send's answer.
 * @returns The sender, the addresses asked and the sends.
 */
function slackSender(
  found: Result<PersonalAccount | undefined, ProviderError>,
  answer: Result<void, ProviderError> = ok(undefined),
) {
  const asked: string[] = [];
  const sent: { readonly delivery: NoticeDelivery; readonly to: NoticeRecipient }[] = [];
  const sender: PersonalSender = {
    channel: 'chat',
    service: 'Slack',
    send: async (delivery, to) => {
      sent.push({ delivery, to });
      return answer;
    },
    lookup: async (email) => {
      asked.push(email);
      return found;
    },
  };
  return { sender, asked, sent };
}

/**
 * Builds an email sender that answers every send with a fixed result, and records what it sent.
 * @param answer The send's answer.
 * @returns The sender and the sends.
 */
function emailSender(answer: Result<void, ProviderError>) {
  const sent: { readonly delivery: NoticeDelivery; readonly to: NoticeRecipient }[] = [];
  const sender: PersonalSender = {
    channel: 'email',
    service: 'Email',
    send: async (delivery, to) => {
      sent.push({ delivery, to });
      return answer;
    },
  };
  return { sender, sent };
}

describe('accountNotifications', () => {
  test('answers the defaults, unlinked Slack and the sign-in address to a member who chose nothing', async () => {
    const ada = await seedMember('ada');
    const answer = await createAccountNotifications({ database, senders: [] })(
      {},
      await asMember(ada),
    );
    if (!answer.ok) throw new Error(`the notifications failed: ${answer.error.code}`);
    expect(routes.accountNotifications.output.parse(answer.value)).toEqual({
      chat: { linked: false },
      chatService: null,
      email: ada.email,
      when: notifyDefaults,
      reviewLevel: null,
    });
  });

  test('refuses the local socket, which speaks for nobody', async () => {
    const answer = await createAccountNotifications({ database, senders: [] })(
      {},
      { scope: localScope(), signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
  });

  test('returns the database failure when the database is down', async () => {
    const ada = await seedMember('ada');
    const answer = await createAccountNotifications({ database: unreachable, senders: [] })(
      {},
      await asMember(ada),
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_database_unavailable' } });
  });
});

describe('accountNotificationsWhen', () => {
  test('stores a choice, then changes it in place, on the caller only', async () => {
    const [ada, bob] = await Promise.all([seedMember('ada'), seedMember('bob')]);
    const when = createAccountNotificationsWhen({ database, senders: [] });
    const context = await asMember(ada);
    const on = await when({ event: 'dailySummary', channel: 'email', on: true }, context);
    const off = await when({ event: 'finished', channel: 'chat', on: false }, context);
    const again = await when({ event: 'dailySummary', channel: 'email', on: false }, context);
    expect(on).toMatchObject({ ok: true, value: { when: { dailySummary: { email: true } } } });
    expect(off).toMatchObject({ ok: true, value: { when: { finished: { chat: false } } } });
    expect(again).toMatchObject({ ok: true, value: { when: { dailySummary: { email: false } } } });
    const rows = await database
      .selectFrom('member_notifications')
      .select(['member_id', 'event', 'channel', 'enabled'])
      .where('member_id', 'in', [ada.id, bob.id])
      .orderBy('event')
      .execute();
    expect(rows).toEqual([
      { member_id: ada.id, event: 'dailySummary', channel: 'email', enabled: false },
      { member_id: ada.id, event: 'finished', channel: 'chat', enabled: false },
    ]);
  });

  test('refuses the local socket', async () => {
    const answer = await createAccountNotificationsWhen({ database, senders: [] })(
      { event: 'waiting', channel: 'email', on: true },
      { scope: localScope(), signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
  });
});

describe('accountReviewLevel', () => {
  test("sets and reads the caller's own level, changes it in place, and leaves everyone else's", async () => {
    const [ada, bob] = await Promise.all([seedMember('ada'), seedMember('bob')]);
    const level = createAccountReviewLevel({ database, senders: [] });
    const context = await asMember(ada);
    const blockers = await level({ level: 'ask_blockers' }, context);
    const only = await level({ level: 'review_only' }, context);
    const read = await createAccountNotifications({ database, senders: [] })({}, context);
    expect(blockers).toMatchObject({ ok: true, value: { reviewLevel: 'ask_blockers' } });
    expect(only).toMatchObject({ ok: true, value: { reviewLevel: 'review_only' } });
    expect(read).toMatchObject({ ok: true, value: { reviewLevel: 'review_only' } });
    const rows = await database
      .selectFrom('members')
      .select(['id', 'review_level'])
      .where('id', 'in', [ada.id, bob.id])
      .execute();
    expect(rows.toSorted((left) => (left.id === ada.id ? -1 : 1))).toEqual([
      { id: ada.id, review_level: 'review_only' },
      { id: bob.id, review_level: null },
    ]);
  });

  test('refuses a level that is not one of the four before it reaches the handler', () => {
    const refused = routes.accountReviewLevel.input.safeParse({ level: 'fix_everything' });
    expect(refused.error?.issues.map((issue) => issue.code)).toEqual(['invalid_value']);
  });

  test('refuses the local socket', async () => {
    const answer = await createAccountReviewLevel({ database, senders: [] })(
      { level: 'review_only' },
      { scope: localScope(), signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
  });
});

/**
 * Reads the chat account kept on a member row.
 * @param member The member's id.
 * @returns The chat user and handle.
 */
async function linkOf(member: string) {
  return database
    .selectFrom('members')
    .select(['chat_user', 'chat_handle'])
    .where('id', '=', member)
    .executeTakeFirst();
}

/**
 * Reads the audit entries of chat links about one member.
 * @param email The member's address.
 * @returns Who linked them, the action and its detail.
 */
async function auditOf(email: string) {
  return database
    .selectFrom('audit_log')
    .select(['actor', 'action', 'detail'])
    .where('target', '=', email)
    .where('action', '=', 'member.chat_linked')
    .execute();
}

describe('accountChatLink', () => {
  test("links the Slack account Slack finds for the caller's sign-in address, on their row only", async () => {
    const [ada, bob] = await Promise.all([seedMember('ada'), seedMember('bob')]);
    const slack = slackSender(ok({ user: 'U0ADA00001', handle: 'ada' }));
    const link = createAccountChatLink({ database, senders: [slack.sender] });
    const answer = await link({}, await asMember(ada));
    expect(answer).toMatchObject({
      ok: true,
      value: { chat: { linked: true, handle: 'ada' }, chatService: 'Slack' },
    });
    expect(slack.asked).toEqual([ada.email]);
    expect(slack.sent[0]?.delivery.operationId.startsWith(`link:${ada.id}:`)).toBe(true);
    expect(slack.sent).toMatchObject([
      {
        delivery: {
          notice: {
            kind: 'health',
            state: 'test',
            summary:
              'Linked. EDGAR will message you here about the runs you chose in Settings › Notifications.',
          },
        },
        to: { chatUser: 'U0ADA00001', email: ada.email },
      },
    ]);
    const rows = await database
      .selectFrom('members')
      .select(['id', 'chat_user', 'chat_handle'])
      .where('id', 'in', [ada.id, bob.id])
      .execute();
    expect(rows.toSorted((left) => (left.id === ada.id ? -1 : 1))).toEqual([
      { id: ada.id, chat_user: 'U0ADA00001', chat_handle: 'ada' },
      { id: bob.id, chat_user: null, chat_handle: null },
    ]);
  });

  test('links only by the address the caller signed in with, never another a viewer gives, and keeps an audit entry', async () => {
    const ada = await seedMember('ada');
    expect(routes.accountChatLink.input.safeParse({ chatEmail: 'bob@example.com' }).success).toBe(
      false,
    );
    const slack = slackSender(ok({ user: 'U0ADA00001', handle: 'ada' }));
    await createAccountChatLink({ database, senders: [slack.sender] })({}, await asMember(ada));
    expect(slack.asked).toEqual([ada.email]);
    expect(await auditOf(ada.email)).toEqual([
      {
        actor: ada.id,
        action: 'member.chat_linked',
        detail: { chatUser: 'U0ADA00001', chatEmail: ada.email, handle: 'ada' },
      },
    ]);
  });

  test('refuses as not found when no Slack account uses the address', async () => {
    const ada = await seedMember('ada');
    const slack = slackSender(ok(undefined));
    const answer = await createAccountChatLink({ database, senders: [slack.sender] })(
      {},
      await asMember(ada),
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_chat_user_not_found' } });
  });

  test('refuses as unavailable when Slack fails or no Slack sender can look people up', async () => {
    const ada = await seedMember('ada');
    const context = await asMember(ada);
    const failing = slackSender(err(slackDown));
    const email = emailSender(ok(undefined));
    const answers = [
      await createAccountChatLink({ database, senders: [failing.sender] })({}, context),
      await createAccountChatLink({ database, senders: [email.sender] })({}, context),
    ];
    expect(answers).toMatchObject([
      { ok: false, error: { code: 'error_notifier_unavailable' } },
      { ok: false, error: { code: 'error_notifier_unavailable' } },
    ]);
  });

  test('refuses as unavailable with the reason, and keeps no link, when Slack refuses the confirming message', async () => {
    const ada = await seedMember('ada');
    const refused = { ...slackDown, operation: 'chat.postMessage' };
    const slack = slackSender(ok({ user: 'U0ADA00001', handle: 'ada' }), err(refused));
    const answer = await createAccountChatLink({ database, senders: [slack.sender] })(
      {},
      await asMember(ada),
    );
    expect(answer).toMatchObject({
      ok: false,
      error: {
        code: 'error_notifier_unavailable',
        message: 'Slack cannot link your account right now (error_slack_unavailable).',
      },
    });
    expect(slack.sent).toHaveLength(1);
    const row = await database
      .selectFrom('members')
      .select(['chat_user', 'chat_handle'])
      .where('id', '=', ada.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ chat_user: null, chat_handle: null });
  });

  test('refuses the local socket', async () => {
    const slack = slackSender(ok({ user: 'U0ADA00001', handle: 'ada' }));
    const answer = await createAccountChatLink({ database, senders: [slack.sender] })(
      {},
      { scope: localScope(), signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
    expect(slack.asked).toEqual([]);
  });
});

describe('accountChatUnlink', () => {
  test("unlinks the caller's Slack account and keeps their choices", async () => {
    const ada = await seedMember('ada');
    const context = await asMember(ada);
    const slack = slackSender(ok({ user: 'U0ADA00001', handle: 'ada' }));
    await createAccountChatLink({ database, senders: [slack.sender] })({}, context);
    await createAccountNotificationsWhen({ database, senders: [] })(
      { event: 'finished', channel: 'chat', on: false },
      context,
    );
    const answer = await createAccountChatUnlink({ database, senders: [] })({}, context);
    expect(answer).toMatchObject({
      ok: true,
      value: { chat: { linked: false }, when: { finished: { chat: false } } },
    });
    const row = await database
      .selectFrom('members')
      .select(['chat_user', 'chat_handle'])
      .where('id', '=', ada.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ chat_user: null, chat_handle: null });
  });

  test('refuses the local socket', async () => {
    const answer = await createAccountChatUnlink({ database, senders: [] })(
      {},
      { scope: localScope(), signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
  });
});

describe('accountNotificationsTest', () => {
  test("sends one test email to the caller's sign-in address, straight through the email sender", async () => {
    const ada = await seedMember('ada');
    const email = emailSender(ok(undefined));
    const slack = slackSender(ok(undefined));
    const senders = [slack.sender, email.sender];
    const answer = await createAccountNotificationsTest({ database, senders })(
      {},
      await asMember(ada),
    );
    expect(answer).toEqual(ok({ sentTo: ada.email }));
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]?.to).toEqual({ chatUser: undefined, email: ada.email });
    expect(email.sent[0]?.delivery.notice).toMatchObject({ kind: 'health', state: 'test' });
    const queued = await database
      .selectFrom('outbox')
      .select('id')
      .where('subscriber', 'like', `person:${ada.id}:%`)
      .execute();
    expect(queued).toEqual([]);
  });

  test("answers the email extension's list as where the test went when it mails only its list", async () => {
    const ada = await seedMember('ada');
    const email = emailSender(ok(undefined));
    const listed = { ...email.sender, listed: ['owner@example.com', 'second@example.com'] };
    const answer = await createAccountNotificationsTest({ database, senders: [listed] })(
      {},
      await asMember(ada),
    );
    expect(answer).toEqual(ok({ sentTo: 'owner@example.com, second@example.com' }));
    expect(email.sent).toHaveLength(1);
  });

  test('refuses as unavailable when the send fails or no email sender is mounted', async () => {
    const ada = await seedMember('ada');
    const context = await asMember(ada);
    const failing = emailSender(err({ ...slackDown, code: 'error_email_unavailable' }));
    const slack = slackSender(ok(undefined));
    const answers = [
      await createAccountNotificationsTest({ database, senders: [failing.sender] })({}, context),
      await createAccountNotificationsTest({ database, senders: [slack.sender] })({}, context),
    ];
    expect(answers).toMatchObject([
      { ok: false, error: { code: 'error_email_unavailable' } },
      { ok: false, error: { code: 'error_email_unavailable' } },
    ]);
  });

  test('refuses the local socket and sends nothing', async () => {
    const email = emailSender(ok(undefined));
    const answer = await createAccountNotificationsTest({ database, senders: [email.sender] })(
      {},
      { scope: localScope(), signal },
    );
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_account_member_only' } });
    expect(email.sent).toEqual([]);
  });
});

describe('memberChatLink', () => {
  test("links another member's Slack account by the chat email an Admin gives, and keeps an audit entry naming the Admin", async () => {
    const [admin, charles] = await Promise.all([seedMember('admin'), seedMember('charles')]);
    const slack = slackSender(ok({ user: 'U0CHARLES1', handle: 'charles' }));
    const link = createMemberChatLink({ database, senders: [slack.sender] });
    const input = { email: charles.email, chatEmail: 'charles@acme-labs.example.com' };
    const answer = await link(input, await asMember(admin));
    expect(answer).toEqual(ok({ email: charles.email, handle: 'charles' }));
    expect(slack.asked).toEqual(['charles@acme-labs.example.com']);
    expect(slack.sent).toMatchObject([{ to: { chatUser: 'U0CHARLES1', email: charles.email } }]);
    expect(await linkOf(charles.id)).toEqual({ chat_user: 'U0CHARLES1', chat_handle: 'charles' });
    expect(await linkOf(admin.id)).toEqual({ chat_user: null, chat_handle: null });
    expect(await auditOf(charles.email)).toEqual([
      {
        actor: admin.id,
        action: 'member.chat_linked',
        detail: {
          chatUser: 'U0CHARLES1',
          chatEmail: 'charles@acme-labs.example.com',
          handle: 'charles',
        },
      },
    ]);
  });

  test('links quietly: keeps the account and an audit entry that says quiet, and sends nothing', async () => {
    const [admin, charles] = await Promise.all([seedMember('admin'), seedMember('charles')]);
    const slack = slackSender(ok({ user: 'U0CHARLES1', handle: 'charles' }));
    const link = createMemberChatLink({ database, senders: [slack.sender] });
    const input = { email: charles.email, chatEmail: 'charles@acme-labs.example.com', quiet: true };
    const answer = await link(input, await asMember(admin));
    expect(answer).toEqual(ok({ email: charles.email, handle: 'charles' }));
    expect(slack.asked).toEqual(['charles@acme-labs.example.com']);
    expect(slack.sent).toEqual([]);
    expect(await linkOf(charles.id)).toEqual({ chat_user: 'U0CHARLES1', chat_handle: 'charles' });
    expect(await auditOf(charles.email)).toEqual([
      {
        actor: admin.id,
        action: 'member.chat_linked',
        detail: {
          chatUser: 'U0CHARLES1',
          chatEmail: 'charles@acme-labs.example.com',
          handle: 'charles',
          quiet: true,
        },
      },
    ]);
  });

  test('links quietly only an account the lookup finds, keeping nothing and sending nothing otherwise', async () => {
    const [admin, charles] = await Promise.all([seedMember('admin'), seedMember('charles')]);
    const slack = slackSender(ok(undefined));
    const link = createMemberChatLink({ database, senders: [slack.sender] });
    const input = { email: charles.email, chatEmail: 'charles@acme-labs.example.com', quiet: true };
    const answer = await link(input, await asMember(admin));
    expect(answer).toMatchObject({ ok: false, error: { code: 'error_chat_user_not_found' } });
    expect(slack.sent).toEqual([]);
    expect(await linkOf(charles.id)).toEqual({ chat_user: null, chat_handle: null });
    expect(await auditOf(charles.email)).toEqual([]);
  });

  test('refuses a member nobody signed in as, and a chat email Slack does not know, keeping nothing', async () => {
    const [admin, charles] = await Promise.all([seedMember('admin'), seedMember('charles')]);
    const context = await asMember(admin);
    const missing = createMemberChatLink({
      database,
      senders: [slackSender(ok(undefined)).sender],
    });
    const answers = [
      await missing({ email: 'nobody@example.com', chatEmail: 'nobody@example.com' }, context),
      await missing({ email: charles.email, chatEmail: 'charles@acme-labs.example.com' }, context),
    ];
    expect(answers).toMatchObject([
      { ok: false, error: { code: 'error_member_not_found' } },
      { ok: false, error: { code: 'error_chat_user_not_found' } },
    ]);
    expect(await linkOf(charles.id)).toEqual({ chat_user: null, chat_handle: null });
    expect(await auditOf(charles.email)).toEqual([]);
  });
});
