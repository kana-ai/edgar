import { sql, type Kysely } from 'kysely';

/**
 * Indexes the cards a run owes the tracker by run, so the cards a log source filed today are counted from the day's window runs alone, as the owed writes grow.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`CREATE INDEX owed_writes_filed_index ON owed_writes (run_id) WHERE slot = 'file'`.execute(
    database,
  );
}

/**
 * Drops the index of the cards a run owes.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX owed_writes_filed_index`.execute(database);
}
