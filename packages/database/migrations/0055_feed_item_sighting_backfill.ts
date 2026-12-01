import { sql, type Kysely } from 'kysely';

/**
 * Fills in what 0053 keeps on each log incident stored before it, so Errors counts them: the kind and the first sighting from the item's id, the last sighting from its version, and how many times from its text, or once when the text does not say.
 * It touches only log incidents that keep none, so it runs once and holds row locks on those rows alone.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE feed_items SET
      fingerprint = left(upstream_id, 16),
      first_seen_at = to_timestamp(split_part(upstream_id, '-', 2)::bigint),
      last_seen_at = CASE
        WHEN upstream_version ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$'
          THEN upstream_version::timestamptz
        ELSE received_at
      END,
      seen_count = greatest(coalesce(substring(body FROM 'Seen (\\d{1,9}) times from')::int, 1), 1)
    WHERE fingerprint IS NULL
      AND author_id LIKE 'logs:%'
      AND upstream_id ~ '^[0-9a-f]{16}-\\d{1,12}$'`.execute(database);
}

/**
 * Leaves the filled-in sightings in place: they are what 0053 would have kept, and 0053's own down drops them.
 * @returns Nothing.
 */
export async function down(): Promise<void> {
  await Promise.resolve();
}
