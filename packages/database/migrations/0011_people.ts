import { sql, type Kysely } from 'kysely';

/**
 * Keeps a run's deadline window so a person's answer can grant it again, and lets a notice record the thread its post opened or that nobody was there to post it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE runs ADD COLUMN deadline_seconds integer NULL;
    ALTER TABLE runs ADD CONSTRAINT runs_deadline_seconds_check CHECK (deadline_seconds > 0);
    ALTER TABLE outbox ADD COLUMN thread text NULL;
    ALTER TABLE outbox ADD CONSTRAINT outbox_thread_check CHECK (thread IS NULL OR status = 'delivered');
    ALTER TABLE outbox DROP CONSTRAINT outbox_status_check;
    ALTER TABLE outbox ADD CONSTRAINT outbox_status_check CHECK (status IN ('pending','sending','delivered','skipped','dead'))`.execute(
    database,
  );
}

/**
 * Removes the deadline window, the notice thread and the skipped status; a skipped notice blocks it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE outbox DROP CONSTRAINT outbox_status_check;
    ALTER TABLE outbox ADD CONSTRAINT outbox_status_check CHECK (status IN ('pending','sending','delivered','dead'));
    ALTER TABLE outbox DROP CONSTRAINT outbox_thread_check;
    ALTER TABLE outbox DROP COLUMN thread;
    ALTER TABLE runs DROP CONSTRAINT runs_deadline_seconds_check;
    ALTER TABLE runs DROP COLUMN deadline_seconds`.execute(database);
}
