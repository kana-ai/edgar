import { sql, type Kysely } from 'kysely';

/**
 * Lets the application role delete from member_grants, where taking a member out or leaving the workspace drops every project grant of the member; 0048 created the table without DELETE, so both were refused.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`GRANT DELETE ON member_grants TO edgar_application`.execute(database);
}

/**
 * Takes the delete back, so the application role only reads, adds and changes project grants again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`REVOKE DELETE ON member_grants FROM edgar_application`.execute(database);
}
