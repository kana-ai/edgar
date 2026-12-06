import { sql, type Kysely } from 'kysely';

/**
 * Lets the journal hold delivery_skipped, the line an owed write leaves on its run when it landed but left part of it undone on purpose, such as a card handed to a member the tracker has no account for.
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
        'run_crashed','delivery_skipped'))`.execute(database);
}

/**
 * Takes delivery_skipped out of the journal's event types again; a journal that already holds one refuses it.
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
        'step_looked_up','step_cancelled','signal_kept','signal_consumed','budget_stop','delivery_dead',
        'run_crashed'))`.execute(database);
}
