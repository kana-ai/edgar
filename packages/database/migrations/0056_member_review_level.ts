import { sql, type Kysely } from 'kysely';

/**
 * Keeps the review level each member picked for the pull requests they write; null means they picked none and are at the default.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE members
      ADD COLUMN review_level text NULL,
      ADD CONSTRAINT members_review_level_check CHECK (review_level IN ('just_fix_it', 'ask_blockers', 'ask_everything', 'review_only'))`.execute(
    database,
  );
}

/**
 * Drops the members' review levels; everyone is at the default again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE members DROP COLUMN review_level`.execute(database);
}
