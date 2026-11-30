import { sql, type Kysely } from 'kysely';

/**
 * Keeps, on each stored version of a feed item, whether it was open and whether it was assigned to Edgar, so a card that was closed or handed to a person after its run and then comes back starts its next run; versions stored before this keep neither.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE feed_items
      ADD COLUMN state text,
      ADD COLUMN assigned_to_edgar boolean,
      ADD CONSTRAINT feed_items_state_check CHECK (state IN ('open','closed','merged'))`.execute(
    database,
  );
}

/**
 * Drops the state and assignment of each stored version.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE feed_items
      DROP CONSTRAINT feed_items_state_check,
      DROP COLUMN assigned_to_edgar,
      DROP COLUMN state`.execute(database);
}
