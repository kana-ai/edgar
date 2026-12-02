import { sql, type Kysely } from 'kysely';

/**
 * Lets a session name any runtime a mounted extension provides, not only the four the database once listed; a name keeps its shape.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE sessions
      DROP CONSTRAINT sessions_runtime_check,
      ADD CONSTRAINT sessions_runtime_check CHECK (runtime ~ '^[a-z][a-z0-9-]{1,39}$')`.execute(
    database,
  );
}

/**
 * Lists the four runtimes again for new rows; rows of any other runtime stay, since the check is not validated against them.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE sessions
      DROP CONSTRAINT sessions_runtime_check,
      ADD CONSTRAINT sessions_runtime_check CHECK (runtime IN ('claude-code','claude-sdk','codex','edgar')) NOT VALID`.execute(
    database,
  );
}
