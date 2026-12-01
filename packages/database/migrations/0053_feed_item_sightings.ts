import { sql, type Kysely } from 'kysely';

/**
 * Keeps what a sighting of a problem says on its item: what stays the same across its sightings, how many times it was seen, and when first and last, so Errors can group the sightings of each kind and count them; items stored before keep none.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE feed_items
      ADD COLUMN fingerprint text NULL,
      ADD COLUMN seen_count integer NULL,
      ADD COLUMN first_seen_at timestamptz(3) NULL,
      ADD COLUMN last_seen_at timestamptz(3) NULL,
      ADD CONSTRAINT feed_items_fingerprint_check CHECK (char_length(fingerprint) BETWEEN 1 AND 200),
      ADD CONSTRAINT feed_items_seen_count_check CHECK (seen_count >= 1)`.execute(database);
  await sql`
    CREATE INDEX feed_items_sightings_index ON feed_items (feed_id, upstream_id, received_at DESC)
      WHERE fingerprint IS NOT NULL`.execute(database);
}

/**
 * Drops what sightings kept on their items; Errors then has nothing to group.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX feed_items_sightings_index`.execute(database);
  await sql`
    ALTER TABLE feed_items
      DROP COLUMN last_seen_at,
      DROP COLUMN first_seen_at,
      DROP COLUMN seen_count,
      DROP COLUMN fingerprint`.execute(database);
}
