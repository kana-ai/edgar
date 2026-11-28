import { sql, type Kysely } from 'kysely';

/**
 * Lets the append-only triggers pass a DELETE only while purge_finished_runs has set its transaction-local flag; UPDATE and TRUNCATE are still refused.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function allowPurge(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE OR REPLACE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND current_setting('edgar.purging', true) = 'on' THEN RETURN OLD; END IF;
      RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '0A000';
    END $$`.execute(database);
}

/**
 * Creates purge_finished_runs: as the schema owner, it deletes up to max_runs finished runs older than the cutoff with everything they recorded, and returns how many it deleted.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createPurge(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE FUNCTION purge_finished_runs(cutoff timestamptz, max_runs integer) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      doomed uuid[];
      doomed_sessions uuid[];
    BEGIN
      IF max_runs IS NULL OR max_runs < 1 OR max_runs > 5000 THEN
        RAISE EXCEPTION 'max_runs must be from 1 to 5000' USING ERRCODE = '22023';
      END IF;
      SELECT coalesce(array_agg(id), '{}') INTO doomed FROM (
        SELECT id FROM runs
        WHERE status IN ('succeeded','failed','cancelled') AND finished_at < cutoff
        ORDER BY finished_at, id
        LIMIT max_runs
        FOR UPDATE SKIP LOCKED
      ) picked;
      IF cardinality(doomed) = 0 THEN RETURN 0; END IF;
      SELECT coalesce(array_agg(id), '{}') INTO doomed_sessions FROM sessions WHERE run_id = ANY (doomed);
      PERFORM set_config('edgar.purging', 'on', true);
      UPDATE memories SET source_run_id = NULL WHERE source_run_id = ANY (doomed);
      UPDATE agents SET created_by_run = NULL WHERE created_by_run = ANY (doomed);
      UPDATE feed_items SET run_id = NULL WHERE run_id = ANY (doomed);
      UPDATE runs SET retry_of = NULL, retry_from_stage = NULL WHERE retry_of = ANY (doomed);
      UPDATE sessions SET parent_session_id = NULL
        WHERE parent_session_id = ANY (doomed_sessions) OR id = ANY (doomed_sessions);
      UPDATE sessions SET transcript_id = NULL
        WHERE transcript_id IN (SELECT id FROM artifacts WHERE run_id = ANY (doomed));
      DELETE FROM session_events WHERE session_id = ANY (doomed_sessions);
      DELETE FROM usage WHERE session_id = ANY (doomed_sessions) OR run_id = ANY (doomed);
      DELETE FROM sessions WHERE id = ANY (doomed_sessions);
      DELETE FROM artifacts WHERE run_id = ANY (doomed);
      DELETE FROM signals WHERE run_id = ANY (doomed);
      DELETE FROM step_events WHERE run_id = ANY (doomed);
      DELETE FROM steps WHERE run_id = ANY (doomed);
      DELETE FROM outbox WHERE run_id = ANY (doomed);
      DELETE FROM owed_writes WHERE run_id = ANY (doomed);
      DELETE FROM leases WHERE kind = 'run' AND subject_id = ANY (doomed);
      DELETE FROM runs WHERE id = ANY (doomed);
      PERFORM set_config('edgar.purging', 'off', true);
      RETURN cardinality(doomed);
    END $$;
    REVOKE ALL ON FUNCTION purge_finished_runs(timestamptz, integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION purge_finished_runs(timestamptz, integer) TO edgar_application;
    CREATE INDEX runs_finished_index ON runs (finished_at, id) WHERE status IN ('succeeded','failed','cancelled')`.execute(
    database,
  );
}

/**
 * Lets a dynamic agent outlive the run that created it: retention clears created_by_run, so only a permanent agent must have none.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function looseAgentOrigin(database: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE agents DROP CONSTRAINT agents_origin_check;
    ALTER TABLE agents ADD CONSTRAINT agents_origin_check CHECK (kind = 'dynamic' OR created_by_run IS NULL)`.execute(
    database,
  );
}

/**
 * Adds retention: the purge function, the triggers' purge exception, the index the purge reads, and an agent origin a purge may clear.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await allowPurge(database);
  await looseAgentOrigin(database);
  await createPurge(database);
}

/**
 * Removes retention, restores the triggers that refuse every change and the strict agent origin; a dynamic agent whose run was purged blocks it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP INDEX runs_finished_index;
    DROP FUNCTION purge_finished_runs(timestamptz, integer);
    ALTER TABLE agents DROP CONSTRAINT agents_origin_check;
    ALTER TABLE agents ADD CONSTRAINT agents_origin_check CHECK ((kind = 'dynamic') = (created_by_run IS NOT NULL));
    CREATE OR REPLACE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '0A000'; END $$`.execute(
    database,
  );
}
