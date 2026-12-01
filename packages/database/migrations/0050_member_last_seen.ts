import { sql, type Kysely } from 'kysely';

/**
 * Keeps when each member last used EDGAR, so Settings › Members can show it; the access step writes it at most once every five minutes per member.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE members ADD COLUMN last_seen_at timestamptz(3) NULL`.execute(database);
}

/**
 * Drops when each member was last seen; Members shows "Not recorded" again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE members DROP COLUMN last_seen_at`.execute(database);
}
