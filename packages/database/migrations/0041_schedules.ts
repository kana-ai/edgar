import { sql, type Kysely } from 'kysely';

/**
 * Adds when each mount's schedule runs next, so one worker of the workspace runs it at a time, with its failures in a row and the code of the last one.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE schedules (
      mount_id    text NOT NULL,
      due_at      timestamptz NOT NULL DEFAULT now(),
      failures    integer NOT NULL DEFAULT 0,
      last_code   text NULL,
      updated_at  timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT schedules_pkey PRIMARY KEY (mount_id),
      CONSTRAINT schedules_mount_check CHECK (length(mount_id) BETWEEN 1 AND 63),
      CONSTRAINT schedules_failures_check CHECK (failures >= 0),
      CONSTRAINT schedules_last_code_check CHECK (length(last_code) <= 200)
    )`.execute(database);
}

/**
 * Drops the mounts' schedules.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE schedules`.execute(database);
}
