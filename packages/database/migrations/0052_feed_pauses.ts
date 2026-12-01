import { sql, type Kysely } from 'kysely';

/**
 * Keeps who paused a feeder, when and why, so Integrations can say it; no member is the server's own command line, or EDGAR itself after cards that changed nothing.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE feeds
      ADD COLUMN paused_by uuid NULL,
      ADD COLUMN paused_at timestamptz(3) NULL,
      ADD COLUMN pause_reason text NULL,
      ADD CONSTRAINT feeds_paused_by_fkey FOREIGN KEY (paused_by) REFERENCES members (id) ON DELETE RESTRICT,
      ADD CONSTRAINT feeds_pause_reason_check CHECK (char_length(pause_reason) BETWEEN 1 AND 500)`.execute(
    database,
  );
}

/**
 * Drops who paused a feeder, when and why; a feeder is only paused or polled again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE feeds
      DROP COLUMN pause_reason,
      DROP COLUMN paused_at,
      DROP COLUMN paused_by`.execute(database);
}
