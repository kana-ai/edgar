import { sql, type Kysely } from 'kysely';

const finished = "status IN ('succeeded','failed','cancelled')";

/**
 * Makes delete_finished_run refuse a run that another run retries, so a kept retry never loses the run it retries and with it its card's family; it answers whether it deleted the run, and the retries that kept it.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP FUNCTION delete_finished_run(uuid);
    CREATE FUNCTION delete_finished_run(target uuid, OUT deleted boolean, OUT retries uuid[])
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      picked uuid;
    BEGIN
      deleted := false;
      retries := '{}';
      SELECT id INTO picked FROM runs WHERE id = target AND ${sql.raw(finished)} FOR UPDATE;
      IF picked IS NULL THEN RETURN; END IF;
      WITH RECURSIVE kept AS (
        SELECT id FROM runs WHERE retry_of = picked
        UNION
        SELECT runs.id FROM runs JOIN kept ON runs.retry_of = kept.id
      )
      SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO retries FROM kept;
      IF cardinality(retries) > 0 THEN RETURN; END IF;
      PERFORM purge_runs(ARRAY[picked]);
      deleted := true;
    END $$;
    REVOKE ALL ON FUNCTION delete_finished_run(uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION delete_finished_run(uuid) TO edgar_application`.execute(database);
}

/**
 * Puts back the delete that clears the link a retry keeps to the run it retries.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP FUNCTION delete_finished_run(uuid);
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
