import { sql, type Kysely } from 'kysely';

/**
 * Adds what each person chose to hear and where: one row per event and channel they changed from the default, and the Slack account a person linked, by its user id and handle.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE members
      ADD COLUMN slack_user text NULL,
      ADD COLUMN slack_handle text NULL,
      ADD CONSTRAINT members_slack_check CHECK ((slack_user IS NULL) = (slack_handle IS NULL) AND char_length(slack_user) BETWEEN 1 AND 64 AND char_length(slack_handle) BETWEEN 1 AND 120);
    CREATE TABLE member_notifications (
      member_id   uuid NOT NULL,
      event       text NOT NULL,
      channel     text NOT NULL,
      enabled     boolean NOT NULL,
      updated_at  timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT member_notifications_pkey PRIMARY KEY (member_id, event, channel),
      CONSTRAINT member_notifications_member_fkey FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE CASCADE,
      CONSTRAINT member_notifications_event_check CHECK (event IN ('waiting', 'finished', 'failed', 'keyRefused', 'dailySummary')),
      CONSTRAINT member_notifications_channel_check CHECK (channel IN ('slack', 'email'))
    )`.execute(database);
}

/**
 * Drops the people's notification choices and linked Slack accounts.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE member_notifications;
    ALTER TABLE members DROP COLUMN slack_user, DROP COLUMN slack_handle`.execute(database);
}
