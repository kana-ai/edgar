import { sql, type Kysely } from 'kysely';

const finished = "status IN ('succeeded','failed','cancelled')";

const deletes = `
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
      PERFORM set_config('edgar.purging', 'off', true);`;

const pick = `
      IF max_runs IS NULL OR max_runs < 1 OR max_runs > 5000 THEN
        RAISE EXCEPTION 'max_runs must be from 1 to 5000' USING ERRCODE = '22023';
      END IF;
      SELECT coalesce(array_agg(id), '{}') INTO doomed FROM (
        SELECT id FROM runs
        WHERE ${finished} AND finished_at < cutoff
        ORDER BY finished_at, id
        LIMIT max_runs
        FOR UPDATE SKIP LOCKED
      ) picked;
      IF cardinality(doomed) = 0 THEN RETURN 0; END IF;`;

/**
 * Creates purge_runs, which deletes the given runs with everything they recorded, and makes the retention purge call it; nobody but the schema owner may call it.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function sharePurge(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE FUNCTION purge_runs(doomed uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      doomed_sessions uuid[];
    BEGIN${sql.raw(deletes)}
    END $$;
    REVOKE ALL ON FUNCTION purge_runs(uuid[]) FROM PUBLIC;
    CREATE OR REPLACE FUNCTION purge_finished_runs(cutoff timestamptz, max_runs integer) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      doomed uuid[];
    BEGIN${sql.raw(pick)}
      PERFORM purge_runs(doomed);
      RETURN cardinality(doomed);
    END $$`.execute(database);
}

/**
 * Creates delete_finished_run: as the schema owner, it deletes one finished run with everything it recorded and answers true, or answers false when no finished run has that id.
 * @param database The migration connection.
 * @returns Nothing.
 */
async function createDelete(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE FUNCTION delete_finished_run(target uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      picked uuid;
    BEGIN
      SELECT id INTO picked FROM runs WHERE id = target AND ${sql.raw(finished)} FOR UPDATE;
      IF picked IS NULL THEN RETURN false; END IF;
      PERFORM purge_runs(ARRAY[picked]);
      RETURN true;
    END $$;
    REVOKE ALL ON FUNCTION delete_finished_run(uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION delete_finished_run(uuid) TO edgar_application`.execute(database);
}

/**
 * Lets an admin delete one finished run: the retention purge and the new delete share one function that removes a run with everything it recorded.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sharePurge(database);
  await createDelete(database);
}

/**
 * Drops the delete of one run and puts the retention purge's own deletes back.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP FUNCTION delete_finished_run(uuid);
    CREATE OR REPLACE FUNCTION purge_finished_runs(cutoff timestamptz, max_runs integer) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      doomed uuid[];
      doomed_sessions uuid[];
    BEGIN${sql.raw(pick)}${sql.raw(deletes)}
      RETURN cardinality(doomed);
    END $$;
    DROP FUNCTION purge_runs(uuid[])`.execute(database);
}
