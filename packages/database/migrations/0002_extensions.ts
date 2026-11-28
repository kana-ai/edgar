import { sql, type Kysely } from 'kysely';

/**
 * Installs the vector extension, which the search extension needs, then the search extension, and lets the group role use the search schemas.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE EXTENSION IF NOT EXISTS vector;
    CREATE EXTENSION IF NOT EXISTS pg_search;
    GRANT USAGE ON SCHEMA paradedb, pdb TO edgar_application`.execute(database);
}

/**
 * Removes both extensions, the search extension first.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP EXTENSION IF EXISTS pg_search;
    DROP EXTENSION IF EXISTS vector`.execute(database);
}
