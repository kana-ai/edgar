import { sql, type Kysely } from 'kysely';

/**
 * Lets a cancelled step record the step a person sent its run back to.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE steps DROP CONSTRAINT steps_jump_check;
    ALTER TABLE steps ADD CONSTRAINT steps_jump_check CHECK (jump_to IS NULL OR status = 'cancelled' OR (kind = 'local' AND status = 'succeeded'))`.execute(
    database,
  );
}

/**
 * Allows a jump only on a succeeded local step again; a returned run blocks it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE steps DROP CONSTRAINT steps_jump_check;
    ALTER TABLE steps ADD CONSTRAINT steps_jump_check CHECK (jump_to IS NULL OR (kind = 'local' AND status = 'succeeded'))`.execute(
    database,
  );
}
