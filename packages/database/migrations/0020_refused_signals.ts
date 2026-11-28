import { sql, type Kysely } from 'kysely';

/**
 * Lets a signal be refused: a wait whose step cannot read a kept signal marks it refused and goes on waiting, and a refused signal no longer holds its dedupe key, so a readable answer can still come.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE signals
      DROP CONSTRAINT signals_status_check,
      ADD CONSTRAINT signals_status_check CHECK (status IN ('kept','consumed','refused')),
      DROP CONSTRAINT signals_dedupe_unique;
    CREATE UNIQUE INDEX signals_dedupe_unique ON signals (run_id, name, dedupe_key) WHERE status <> 'refused'`.execute(
    database,
  );
}

/**
 * Drops the refused signals, which no step ever read, and restores the plain status and dedupe rules.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DELETE FROM signals WHERE status = 'refused';
    DROP INDEX signals_dedupe_unique;
    ALTER TABLE signals
      DROP CONSTRAINT signals_status_check,
      ADD CONSTRAINT signals_status_check CHECK (status IN ('kept','consumed')),
      ADD CONSTRAINT signals_dedupe_unique UNIQUE (run_id, name, dedupe_key)`.execute(database);
}
