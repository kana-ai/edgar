import { sql, type Kysely } from 'kysely';

/**
 * Indexes what an Admin's health counters count, so they read only the matching rows as the tables grow: the dead messages and failed writes by when they settled, and the parked runs.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX outbox_dead_index ON outbox (ready_at) WHERE status = 'dead';
    CREATE INDEX owed_writes_failed_index ON owed_writes (updated_at) WHERE status = 'failed';
    CREATE INDEX runs_parked_index ON runs (id) WHERE status = 'parked'`.execute(database);
}

/**
 * Drops the health counters' indexes.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP INDEX outbox_dead_index;
    DROP INDEX owed_writes_failed_index;
    DROP INDEX runs_parked_index`.execute(database);
}
