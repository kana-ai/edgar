import { sql, type Kysely } from 'kysely';

/**
 * Drops the lent flag from stored credentials: a credential pays only for the runs its owner starts, and an extension that lends keys keeps its own record.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX IF EXISTS credentials_lent_index`.execute(database);
  await sql`ALTER TABLE credentials DROP COLUMN lent`.execute(database);
}

/**
 * Puts the lent flag back, off for every credential, with its index; which ones were lent is not kept.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE credentials ADD COLUMN lent boolean NOT NULL DEFAULT false`.execute(
    database,
  );
  await sql`CREATE INDEX credentials_lent_index ON credentials (provider, created_at) WHERE lent AND state <> 'retired'`.execute(
    database,
  );
}
