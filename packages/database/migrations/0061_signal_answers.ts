import { sql, type Kysely } from 'kysely';

/**
 * Keeps who sent an answer, and in which words, until the wait takes it; null means no person is named for the signal. A release that does not know the column leaves it empty.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE signals ADD COLUMN answered jsonb NULL`.execute(database);
}

/**
 * Drops who sent each answer; the answers themselves stay.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE signals DROP COLUMN answered`.execute(database);
}
