import { sql, type Kysely } from 'kysely';

/**
 * Adds a credential's hint: the last four characters of an API key, kept when it is stored so a list never opens a sealed value; a subscription and every credential stored before have none.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE credentials
      ADD COLUMN hint text NULL,
      ADD CONSTRAINT credentials_hint_check CHECK (hint IS NULL OR (kind = 'api_key' AND char_length(hint) BETWEEN 1 AND 4))`.execute(
    database,
  );
}

/**
 * Drops the hint; the sealed values are untouched.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE credentials DROP COLUMN hint`.execute(database);
}
