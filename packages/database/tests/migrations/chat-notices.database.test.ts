import { afterAll, describe, expect, test } from 'bun:test';
import { sql, type Kysely } from 'kysely';
import { freshDatabase } from '../../src/harness';
import { migrateDown, migrateToLatest, openMigrationDatabase } from '../../src/migrate/run';

const fresh = await freshDatabase();
const owner = openMigrationDatabase(fresh.url);

afterAll(async () => {
  await owner.destroy();
  await fresh.drop();
});

/**
 * Reads a member's linked account, their stored choices and every outbox lane, under the names the current schema uses.
 * @param database The migration connection.
 * @param member The member.
 * @param prefix The account columns' prefix, chat or slack.
 * @returns The account, the choices and the lanes.
 */
async function snapshot(database: Kysely<unknown>, member: string, prefix: 'chat' | 'slack') {
  const account = await sql<{ user: string | null; handle: string | null }>`
    SELECT ${sql.ref(`${prefix}_user`)} AS user, ${sql.ref(`${prefix}_handle`)} AS handle
    FROM members WHERE id = ${member}`.execute(database);
  const choices = await sql<{ event: string; channel: string; enabled: boolean }>`
    SELECT event, channel, enabled FROM member_notifications
    WHERE member_id = ${member} ORDER BY event, channel`.execute(database);
  const lanes = await sql<{ subscriber: string; status: string }>`
    SELECT subscriber, status FROM outbox ORDER BY dedupe_key`.execute(database);
  return { account: account.rows[0], choices: choices.rows, lanes: lanes.rows };
}

/**
 * Reverts migrations, newest first, until the one named is undone, so migrations added after it do not move the test's starting point.
 * @param database The migration connection.
 * @param name The migration to revert.
 * @returns Whether it was reverted.
 */
async function revertThrough(database: Kysely<unknown>, name: string): Promise<boolean> {
  for (;;) {
    const reverted = await migrateDown(database);
    if (!reverted.ok || reverted.value.length === 0) return false;
    if (reverted.value.includes(name)) return true;
  }
}

describe('0051_chat_notices', () => {
  test("keeps a person's link, choices and queued notices across the move to chat and back", async () => {
    expect(await revertThrough(owner, '0051_chat_notices')).toBe(true);
    const seeded = await sql<{ id: string }>`
      INSERT INTO members (identity, email, display_name, slack_user, slack_handle)
      VALUES ('ada-subject', 'ada@example.com', 'Ada', 'U0ADA00001', 'ada') RETURNING id`.execute(
      owner,
    );
    const ada = seeded.rows[0]?.id ?? '';
    await sql`
      INSERT INTO member_notifications (member_id, event, channel, enabled) VALUES
        (${ada}, 'failed', 'slack', false), (${ada}, 'keyRefused', 'email', false)`.execute(owner);
    await sql`
      INSERT INTO outbox (subscriber, dedupe_key, payload, max_attempts, status) VALUES
        (${`person:${ada}:slack`}, 'a-pending', '{}', 3, 'pending'),
        (${`person:${ada}:slack`}, 'b-delivered', '{}', 3, 'delivered'),
        (${`person:${ada}:email`}, 'c-email', '{}', 3, 'pending'),
        ('slack', 'd-channel', '{}', 3, 'pending')`.execute(owner);
    expect((await migrateToLatest(owner)).ok).toBe(true);
    const moved = await snapshot(owner, ada, 'chat');
    expect(await revertThrough(owner, '0051_chat_notices')).toBe(true);
    const restored = await snapshot(owner, ada, 'slack');
    expect((await migrateToLatest(owner)).ok).toBe(true);
    expect(moved).toEqual({
      account: { user: 'U0ADA00001', handle: 'ada' },
      choices: [
        { event: 'failed', channel: 'chat', enabled: false },
        { event: 'keyRefused', channel: 'email', enabled: false },
      ],
      lanes: [
        { subscriber: `person:${ada}:chat`, status: 'pending' },
        { subscriber: `person:${ada}:chat`, status: 'delivered' },
        { subscriber: `person:${ada}:email`, status: 'pending' },
        { subscriber: 'slack', status: 'pending' },
      ],
    });
    expect(restored).toEqual({
      ...moved,
      choices: [
        { event: 'failed', channel: 'slack', enabled: false },
        { event: 'keyRefused', channel: 'email', enabled: false },
      ],
      lanes: moved.lanes.map((lane) => ({
        ...lane,
        subscriber: lane.subscriber.replace(/:chat$/, ':slack'),
      })),
    });
  });

  test('refuses a choice on the old channel name once moved', async () => {
    const seeded = await sql<{ id: string }>`
      INSERT INTO members (identity, email, display_name) VALUES ('bo-subject', 'bo@example.com', 'Bo')
      RETURNING id`.execute(owner);
    const bo = seeded.rows[0]?.id ?? '';
    const refused = await sql`
      INSERT INTO member_notifications (member_id, event, channel, enabled)
      VALUES (${bo}, 'failed', 'slack', true)`
      .execute(owner)
      .then(
        () => 'stored',
        (error: unknown) => (error instanceof Error ? 'refused' : 'unknown'),
      );
    expect(refused).toBe('refused');
  });
});
