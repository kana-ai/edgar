import { afterAll, describe, expect, test } from 'bun:test';
import {
  memberId,
  notifyDefaults,
  ok,
  type MemberId,
  type NoticeRecipient,
  type NotifyChannel,
  type PersonalSender,
} from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, runStatement } from '@edgar/database/harness';
import { sql } from 'kysely';
import { choicesOf } from '../../src/delivery/people';
import {
  deliverPersonal,
  enqueuePersonal,
  personalSubscriber,
  personOf,
} from '../../src/delivery/personal';
import type { QueuedNotice } from '../../src/delivery/notify';
import type { OutboxMessage } from '../../src/delivery/outbox';

const fresh = await freshDatabase();

afterAll(async () => {
  await fresh.drop();
});

/**
 * Inserts a person.
 * @param name Their identity and the start of their email.
 * @param archived Whether they left the workspace.
 * @returns Their member id.
 */
async function personNamed(name: string, archived = false): Promise<MemberId> {
  const row = await fresh.database
    .insertInto('members')
    .values({
      identity: name,
      email: `${name}@example.com`,
      display_name: name,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (archived)
    await fresh.database
      .updateTable('members')
      .set({ archived_at: sql`created_at + interval '1 second'` })
      .where('id', '=', row.id)
      .execute();
  return memberId.parse(row.id);
}

/**
 * Reads the outbox subscribers a dedupe key was queued for.
 * @param key The dedupe key.
 * @returns The subscribers, sorted.
 */
async function queuedFor(key: string): Promise<string[]> {
  const rows = await fresh.database
    .selectFrom('outbox')
    .select('subscriber')
    .where('dedupe_key', '=', key)
    .execute();
  return rows.map((row) => row.subscriber).toSorted();
}

const notice: QueuedNotice = { kind: 'health', state: 'daily', summary: 'Two runs finished.' };

describe('personal notices', () => {
  test('a person who changed nothing hears each event where the defaults say', async () => {
    const ada = await personNamed('ada');
    const choices = await choicesOf(fresh.database, [ada]);
    expect(choices.get(ada)).toEqual(notifyDefaults);
  });

  test('queues one row per person and channel they chose, once, and none for a person who left', async () => {
    const ada = await personNamed('ada-two');
    const bo = await personNamed('bo');
    const gone = await personNamed('gone', true);
    await fresh.database
      .insertInto('member_notifications')
      .values([
        { member_id: bo, event: 'failed', channel: 'chat', enabled: false },
        { member_id: bo, event: 'failed', channel: 'email', enabled: true },
      ])
      .execute();
    const queue = () =>
      transaction(fresh.database, async (open) => {
        await enqueuePersonal(open, {
          runId: null,
          event: 'failed',
          dedupeKey: 'failed:1',
          notice,
          people: [ada, bo, bo, gone],
        });
        return ok(undefined);
      });
    await queue();
    await queue();
    expect(await queuedFor('failed:1')).toEqual(
      [
        personalSubscriber(ada, 'chat'),
        personalSubscriber(ada, 'email'),
        personalSubscriber(bo, 'email'),
      ].toSorted(),
    );
  });

  test('reads a person subscriber back, and nothing from any other subscriber', async () => {
    const ada = await personNamed('ada-three');
    expect(personOf(personalSubscriber(ada, 'email'))).toEqual({ member: ada, channel: 'email' });
    expect(personOf('notifier')).toBeUndefined();
    expect(personOf(`person:${ada}:fax`)).toBeUndefined();
  });

  test('refuses a choice of an event or channel that does not exist', async () => {
    const ada = await personNamed('ada-four');
    expect(
      await runStatement(
        fresh.database,
        sql`INSERT INTO member_notifications (member_id, event, channel, enabled) VALUES (${ada}, 'lunch', 'chat', true)`,
      ),
    ).toMatchObject({
      ok: false,
      error: {
        code: 'error_database_check_violation',
        constraint: 'member_notifications_event_check',
      },
    });
  });
});

/**
 * Builds a sender on one channel that records who it sent to, and says a send went out once it did.
 * @param channel The channel it serves.
 * @returns The sender and the people it sent to.
 */
function recording(channel: NotifyChannel) {
  const sent: NoticeRecipient[] = [];
  const sender: PersonalSender = {
    channel,
    service: channel === 'chat' ? 'Teamchat' : 'Email',
    send: async (_delivery, to) => {
      sent.push(to);
      return ok(undefined);
    },
    find: async () => ok(sent.length > 0),
  };
  return { sender, sent };
}

/**
 * Builds a claimed row of a person's notice.
 * @param member The person.
 * @param channel The channel.
 * @param attempts The attempt it is on.
 * @returns The row.
 */
function rowFor(member: MemberId, channel: NotifyChannel, attempts = 1): OutboxMessage {
  return {
    id: '019ac8a0-0000-7000-8000-000000000001',
    subscriber: personalSubscriber(member, channel),
    runId: null,
    dedupeKey: 'daily:1',
    payload: { kind: 'health', state: 'daily', summary: 'Two runs finished.' },
    attempts,
    maxAttempts: 10,
    lease: { epoch: 1, tokenHash: Buffer.from('hash') },
  };
}

describe('delivering a personal notice', () => {
  test('sends an email to the address the person signed in with, and not again on a retry that finds it', async () => {
    const ada = await personNamed('ada-mail');
    const email = recording('email');
    const signal = new AbortController().signal;
    expect(
      await deliverPersonal(fresh.database, [email.sender], rowFor(ada, 'email'), signal),
    ).toEqual({ ok: true, value: undefined });
    expect(
      await deliverPersonal(fresh.database, [email.sender], rowFor(ada, 'email', 2), signal),
    ).toEqual({ ok: true, value: undefined });
    expect(email.sent).toEqual([{ email: 'ada-mail@example.com', chatUser: undefined }]);
  });

  test('skips chat for a person who linked no account, and sends to the one they linked', async () => {
    const bo = await personNamed('bo-slack');
    const slack = recording('chat');
    const signal = new AbortController().signal;
    expect(
      await deliverPersonal(fresh.database, [slack.sender], rowFor(bo, 'chat'), signal),
    ).toEqual({
      ok: true,
      value: 'skipped',
    });
    await fresh.database
      .updateTable('members')
      .set({ chat_user: 'U0BO000001', chat_handle: 'bo' })
      .where('id', '=', bo)
      .execute();
    await deliverPersonal(fresh.database, [slack.sender], rowFor(bo, 'chat'), signal);
    expect(slack.sent).toEqual([{ email: 'bo-slack@example.com', chatUser: 'U0BO000001' }]);
  });

  test('skips a person who left, and a channel no notifier serves', async () => {
    const gone = await personNamed('gone-two', true);
    const ada = await personNamed('ada-none');
    const email = recording('email');
    const signal = new AbortController().signal;
    expect(
      await deliverPersonal(fresh.database, [email.sender], rowFor(gone, 'email'), signal),
    ).toEqual({
      ok: true,
      value: 'skipped',
    });
    expect(
      await deliverPersonal(fresh.database, [email.sender], rowFor(ada, 'chat'), signal),
    ).toEqual({
      ok: true,
      value: 'skipped',
    });
    expect(email.sent).toEqual([]);
  });
});
