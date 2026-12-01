import { afterAll, describe, expect, test } from 'bun:test';
import { memberId, notifyDefaults, ok, type MemberId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, runStatement } from '@edgar/database/harness';
import { sql } from 'kysely';
import {
  choicesOf,
  enqueuePersonal,
  personalSubscriber,
  personOf,
} from '../../src/delivery/personal';
import type { QueuedNotice } from '../../src/delivery/notify';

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
        { member_id: bo, event: 'failed', channel: 'slack', enabled: false },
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
        personalSubscriber(ada, 'slack'),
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
        sql`INSERT INTO member_notifications (member_id, event, channel, enabled) VALUES (${ada}, 'lunch', 'slack', true)`,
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
