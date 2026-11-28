import { sql, type Kysely } from 'kysely';

/**
 * Lets a feed position hold up to 16 KiB, so one feeder can follow more repositories than 2 KiB of position allowed.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE cursors
      DROP CONSTRAINT cursors_position_check,
      ADD CONSTRAINT cursors_position_check CHECK (char_length(position) BETWEEN 1 AND 16384)`.execute(
    database,
  );
}

/**
 * Restores the 2 KiB bound; a position longer than that is cleared, so its feed starts its sweep again from the beginning.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE cursors SET position = NULL WHERE char_length(position) > 2048;
    ALTER TABLE cursors
      DROP CONSTRAINT cursors_position_check,
      ADD CONSTRAINT cursors_position_check CHECK (char_length(position) BETWEEN 1 AND 2048)`.execute(
    database,
  );
}
