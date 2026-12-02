import { sql, type Kysely } from 'kysely';

/**
 * Indexes the fingerprint of a retry whose retried run the retention purge deleted, so a sighting still finds what that retry decided without reading every run.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX runs_orphan_retry_fingerprint_index
      ON runs ((coalesce(input->'item', input->'input'->'item')->>'fingerprint'))
      WHERE retry_of IS NULL AND starts_with(trigger_key, 'retry:')`.execute(database);
}

/**
 * Drops the index of purged retries' fingerprints.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX runs_orphan_retry_fingerprint_index`.execute(database);
}
