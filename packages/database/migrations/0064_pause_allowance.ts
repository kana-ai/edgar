import { sql, type Kysely } from 'kysely';

/**
 * Lets an open pause allow one card: the runs of that card in its project, its first run, its retries and the runs it starts again, may start while new work stays paused for every other card, so a fix can be proved one card at a time. Both columns are set or neither.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE pauses
      ADD COLUMN allowed_project_id uuid NULL,
      ADD COLUMN allowed_ticket text NULL,
      ADD CONSTRAINT pauses_allowed_project_id_fkey FOREIGN KEY (allowed_project_id) REFERENCES projects (id) ON DELETE RESTRICT,
      ADD CONSTRAINT pauses_allowed_check CHECK ((allowed_project_id IS NULL) = (allowed_ticket IS NULL));
    GRANT UPDATE (allowed_project_id, allowed_ticket) ON pauses TO edgar_application`.execute(
    database,
  );
}

/**
 * Drops the card a pause allows; a pause holds every card again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE pauses
      DROP CONSTRAINT pauses_allowed_check,
      DROP COLUMN allowed_ticket,
      DROP COLUMN allowed_project_id`.execute(database);
}
