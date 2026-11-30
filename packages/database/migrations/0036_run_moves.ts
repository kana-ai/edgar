import { sql, type Kysely } from 'kysely';

/** The run moves the `runs_move_check` trigger allows, as from and to, frozen at this migration. */
export const runMovePairs = [
  ['pending', 'claimed'],
  ['pending', 'cancelled'],
  ['pending', 'failed'],
  ['claimed', 'running'],
  ['claimed', 'pending'],
  ['claimed', 'cancelled'],
  ['claimed', 'parked'],
  ['running', 'waiting'],
  ['running', 'pending'],
  ['running', 'succeeded'],
  ['running', 'failed'],
  ['running', 'cancelled'],
  ['running', 'parked'],
  ['waiting', 'pending'],
  ['waiting', 'failed'],
  ['waiting', 'cancelled'],
  ['parked', 'pending'],
  ['parked', 'cancelled'],
  ['parked', 'failed'],
] as const;

const allowed = runMovePairs.map(([from, to]) => `'${from}>${to}'`).join(',');

/**
 * Refuses a run state change that the run move table does not list, after the row's own checks, so a raw write cannot skip the engine's state machine.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function up(database: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE FUNCTION refuse_run_move() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    BEGIN
      IF NOT (OLD.status || '>' || NEW.status = ANY (ARRAY[${sql.raw(allowed)}])) THEN
        RAISE EXCEPTION 'a run cannot move from % to %', OLD.status, NEW.status
          USING ERRCODE = '23514', CONSTRAINT = 'runs_move_check', TABLE = 'runs';
      END IF;
      RETURN NULL;
    END $$;
    CREATE TRIGGER runs_move_check AFTER UPDATE OF status ON runs
      FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION refuse_run_move()`.execute(
    database,
  );
}

/**
 * Drops the trigger and its function, so the database no longer checks run moves.
 * @param database The migration connection.
 * @returns Nothing.
 */
export async function down(database: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TRIGGER runs_move_check ON runs;
    DROP FUNCTION refuse_run_move()`.execute(database);
}
