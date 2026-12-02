import { sql, type Kysely } from 'kysely';

/**
 * Stores memory vectors at half precision, which takes half the room and ranks the same; the column holds vectors of any length, since each row names the model that made its own.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE memories ALTER COLUMN embedding TYPE halfvec USING embedding::halfvec`.execute(
    database,
  );
}

/**
 * Stores memory vectors at full precision again; what half precision dropped stays dropped.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE memories ALTER COLUMN embedding TYPE vector USING embedding::vector`.execute(
    database,
  );
}
