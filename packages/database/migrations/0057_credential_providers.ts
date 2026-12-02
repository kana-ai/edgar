import { sql, type Kysely } from 'kysely';

/**
 * Lets a credential name any model provider a mounted runtime uses, not only the two the database once listed; the API refuses a provider no mounted runtime uses.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE credentials DROP CONSTRAINT credentials_provider_check`.execute(database);
}

/**
 * Lists the two providers again for new rows; rows of any other provider stay, since the check is not validated against them.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE credentials
      ADD CONSTRAINT credentials_provider_check CHECK (provider IN ('anthropic','openai')) NOT VALID`.execute(
    database,
  );
}
