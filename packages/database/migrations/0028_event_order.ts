import { sql, type Kysely } from 'kysely';

/**
 * Indexes the step events in the order the events feed pages through them, by time, then run, then number, so a page is read from the index instead of sorting every event.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`CREATE INDEX step_events_order_index ON step_events (at, run_id, n)`.execute(database);
}

/**
 * Drops the index of the events feed's order.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX step_events_order_index`.execute(database);
}
