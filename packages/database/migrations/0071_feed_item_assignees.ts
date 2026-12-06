import { sql, type Kysely } from 'kysely';

/**
 * Keeps, on each stored version of a feed item, the email of the person it was assigned to, when the tracker names one, so a card a run handed to the person who asked for it is told apart from one another person took; versions stored before this keep none.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE feed_items ADD COLUMN assignee_email text`.execute(database);
}

/**
 * Drops the assignee of each stored version.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE feed_items DROP COLUMN assignee_email`.execute(database);
}
