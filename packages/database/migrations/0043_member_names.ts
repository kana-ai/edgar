import { sql, type Kysely } from 'kysely';

/**
 * Adds the name a member gives themselves, unset until they write one; `display_name` stays the email sign-in copies in, which pauses, claim holds and run threads still show.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE members ADD COLUMN name text NULL;
    ALTER TABLE members ADD CONSTRAINT members_name_check CHECK (name IS NULL OR char_length(name) BETWEEN 1 AND 120)`.execute(
    database,
  );
}

/**
 * Drops the members' names; the names they wrote are lost.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE members DROP COLUMN name`.execute(database);
}
