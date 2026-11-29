import { sql, type Kysely } from 'kysely';

/**
 * Indexes the fingerprint of a run's item, so a sighting under a new upstream id, such as a log incident that came back after its quiet window, finds the runs of its problem without reading every run of the project.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX runs_fingerprint_index ON runs ((input->'item'->>'fingerprint'), project_id)
      WHERE input->'item'->>'fingerprint' IS NOT NULL`.execute(database);
}

/**
 * Drops the fingerprint index.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX runs_fingerprint_index`.execute(database);
}
