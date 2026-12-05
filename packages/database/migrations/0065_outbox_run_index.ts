import { sql, type Kysely } from 'kysely';

/**
 * Indexes a run's messages by run and age, so what a run already told is read from that run's rows only, whatever became of them, as the outbox grows.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`CREATE INDEX outbox_run_index ON outbox (run_id, created_at) WHERE run_id IS NOT NULL`.execute(
    database,
  );
}

/**
 * Drops the index of a run's messages.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX outbox_run_index`.execute(database);
}
