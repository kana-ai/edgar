import { sql, type Kysely } from 'kysely';

/**
 * Adds parent_id to owed_writes: the upstream comment an owed comment replies to, so a reply lands in its thread; null for every other write.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE owed_writes
      ADD COLUMN parent_id text NULL,
      ADD CONSTRAINT owed_writes_parent_check CHECK (parent_id IS NULL OR char_length(parent_id) BETWEEN 1 AND 300)`.execute(
    database,
  );
}

/**
 * Drops parent_id; replies still owed are sent as top-level comments.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE owed_writes DROP COLUMN parent_id`.execute(database);
}
