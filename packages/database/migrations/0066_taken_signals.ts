import { sql, type Kysely } from 'kysely';

/**
 * Lets a signal be taken: a comment kept for a busy run is marked taken once the intake acted on it, so it is acted on once, whatever became of the run it was kept for.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE signals
      DROP CONSTRAINT signals_status_check,
      ADD CONSTRAINT signals_status_check CHECK (status IN ('kept','consumed','refused','taken'))`.execute(
    database,
  );
}

/**
 * Drops the taken signals, which only the comment intake read, and restores the earlier status rule.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DELETE FROM signals WHERE status = 'taken';
    ALTER TABLE signals
      DROP CONSTRAINT signals_status_check,
      ADD CONSTRAINT signals_status_check CHECK (status IN ('kept','consumed','refused'))`.execute(
    database,
  );
}
