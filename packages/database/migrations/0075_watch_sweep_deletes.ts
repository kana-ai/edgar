import { sql, type Kysely } from 'kysely';

/**
 * Lets the application role delete from watch_sweeps, where the watch of ended runs drops the check of a run that left its window or is gone; 0067 created the table without DELETE, so every pass of the pull watch was refused.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`GRANT DELETE ON watch_sweeps TO edgar_application`.execute(database);
}

/**
 * Takes the delete back, so the application role only reads, adds and moves sweeps again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`REVOKE DELETE ON watch_sweeps FROM edgar_application`.execute(database);
}
