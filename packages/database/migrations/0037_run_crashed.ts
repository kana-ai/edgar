import { sql, type Kysely } from 'kysely';

/**
 * Lets the journal hold run_crashed, the mark a worker leaves on the run it was executing when it hit a bug, so the reaper charges the crash to that run alone.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE step_events DROP CONSTRAINT step_events_type_check;
    ALTER TABLE step_events ADD CONSTRAINT step_events_type_check CHECK (type IN (
        'run_created','run_claimed','run_started','run_waiting','run_woken','run_requeued','run_parked','run_resumed',
        'run_cancel_requested','run_cancelled','run_succeeded','run_failed',
        'step_started','step_intent','step_unsent','step_succeeded','step_retry','step_failed','step_unknown',
        'step_looked_up','step_cancelled','signal_kept','signal_consumed','budget_stop','delivery_dead',
        'run_crashed'))`.execute(database);
}

/**
 * Takes run_crashed out of the journal's event types again; a journal that already holds one refuses it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE step_events DROP CONSTRAINT step_events_type_check;
    ALTER TABLE step_events ADD CONSTRAINT step_events_type_check CHECK (type IN (
        'run_created','run_claimed','run_started','run_waiting','run_woken','run_requeued','run_parked','run_resumed',
        'run_cancel_requested','run_cancelled','run_succeeded','run_failed',
        'step_started','step_intent','step_unsent','step_succeeded','step_retry','step_failed','step_unknown',
        'step_looked_up','step_cancelled','signal_kept','signal_consumed','budget_stop','delivery_dead'))`.execute(
    database,
  );
}
