import { sql, type Kysely } from 'kysely';

/**
 * Adds when each waiting run's watch next checks it, with its failed checks in a row, and when each watch-wide sweep runs next, so one worker claims a check or a sweep per interval however many workers watch.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE watch_checks (
      run_id    uuid NOT NULL,
      due_at    timestamptz NOT NULL,
      failures  smallint,
      CONSTRAINT watch_checks_pkey PRIMARY KEY (run_id),
      CONSTRAINT watch_checks_run_fkey FOREIGN KEY (run_id) REFERENCES runs (id) ON DELETE CASCADE,
      CONSTRAINT watch_checks_failures_check CHECK (failures >= 0)
    );
    CREATE TABLE watch_sweeps (
      name    text NOT NULL,
      due_at  timestamptz NOT NULL,
      CONSTRAINT watch_sweeps_pkey PRIMARY KEY (name),
      CONSTRAINT watch_sweeps_name_check CHECK (length(name) BETWEEN 1 AND 40)
    )`.execute(database);
}

/**
 * Drops the watches' due times, so every worker checks every waiting run each pass again.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE watch_sweeps;
    DROP TABLE watch_checks`.execute(database);
}
