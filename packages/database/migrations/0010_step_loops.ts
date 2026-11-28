import { sql, type Kysely } from 'kysely';

/**
 * Lets a run repeat steps: each run of a step name gets its own iteration, a local step may record the step it jumped to, and a person wait may have no expiry.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE steps ADD COLUMN iteration integer NOT NULL DEFAULT 0;
    ALTER TABLE steps ADD COLUMN jump_to text NULL;
    ALTER TABLE steps ADD CONSTRAINT steps_iteration_check CHECK (iteration >= 0);
    ALTER TABLE steps ADD CONSTRAINT steps_jump_check CHECK (jump_to IS NULL OR (kind = 'local' AND status = 'succeeded'));
    ALTER TABLE steps DROP CONSTRAINT steps_run_name_unique;
    ALTER TABLE steps ADD CONSTRAINT steps_run_name_iteration_unique UNIQUE (run_id, name, iteration);
    ALTER TABLE runs DROP CONSTRAINT runs_wake_check;
    ALTER TABLE runs ADD CONSTRAINT runs_wake_check CHECK (waiting_on IS NULL OR waiting_on = 'person' OR wake_at IS NOT NULL)`.execute(
    database,
  );
}

/**
 * Removes step loops; a run that repeated a step or waits on a person with no expiry blocks it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE runs DROP CONSTRAINT runs_wake_check;
    ALTER TABLE runs ADD CONSTRAINT runs_wake_check CHECK (waiting_on IS NULL OR wake_at IS NOT NULL);
    ALTER TABLE steps DROP CONSTRAINT steps_run_name_iteration_unique;
    ALTER TABLE steps ADD CONSTRAINT steps_run_name_unique UNIQUE (run_id, name);
    ALTER TABLE steps DROP CONSTRAINT steps_jump_check;
    ALTER TABLE steps DROP CONSTRAINT steps_iteration_check;
    ALTER TABLE steps DROP COLUMN jump_to;
    ALTER TABLE steps DROP COLUMN iteration`.execute(database);
}
