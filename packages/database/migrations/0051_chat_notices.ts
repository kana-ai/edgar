import { sql, type Kysely } from 'kysely';

/**
 * Names a person's chat account and their chat notices for the channel, not for one chat service: the linked account columns, the stored choices and every personal outbox lane move from `slack` to `chat`, keeping each person's link, choices and queued notices.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE members RENAME COLUMN slack_user TO chat_user;
    ALTER TABLE members RENAME COLUMN slack_handle TO chat_handle;
    ALTER TABLE members RENAME CONSTRAINT members_slack_check TO members_chat_check;
    ALTER TABLE member_notifications DROP CONSTRAINT member_notifications_channel_check;
    UPDATE member_notifications SET channel = 'chat' WHERE channel = 'slack';
    ALTER TABLE member_notifications ADD CONSTRAINT member_notifications_channel_check CHECK (channel IN ('chat', 'email'));
    UPDATE outbox SET subscriber = regexp_replace(subscriber, ':slack$', ':chat') WHERE subscriber LIKE 'person:%:slack'`.execute(
    database,
  );
}

/**
 * Restores the Slack names of a person's chat account, choices and outbox lanes.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE outbox SET subscriber = regexp_replace(subscriber, ':chat$', ':slack') WHERE subscriber LIKE 'person:%:chat';
    ALTER TABLE member_notifications DROP CONSTRAINT member_notifications_channel_check;
    UPDATE member_notifications SET channel = 'slack' WHERE channel = 'chat';
    ALTER TABLE member_notifications ADD CONSTRAINT member_notifications_channel_check CHECK (channel IN ('slack', 'email'));
    ALTER TABLE members RENAME CONSTRAINT members_chat_check TO members_slack_check;
    ALTER TABLE members RENAME COLUMN chat_handle TO slack_handle;
    ALTER TABLE members RENAME COLUMN chat_user TO slack_user`.execute(database);
}
