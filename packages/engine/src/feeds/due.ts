import { ok, type Result } from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';

/** How long after a watch checked a run, or ran a sweep, it is due again, in seconds, unless the watch's options set another. */
export const checkSeconds = 60;

/**
 * Claims the runs waiting on a signal whose check is due, longest due first and never checked before any, pushing each one's next check `seconds` forward before any outside call, so one worker checks a run per interval however many workers watch. A run another transaction holds is skipped this pass and claimed by a later one; a run whose due time another worker pushed forward since this pass looked is not claimed.
 * @param open The claim's transaction.
 * @param signal The signal the runs wait on.
 * @param limit The most runs to claim.
 * @param seconds How long until each claimed run is due again.
 * @returns The ids of the claimed runs.
 */
export async function claimChecks(
  open: DatabaseTransaction,
  signal: string,
  limit: number,
  seconds: number,
): Promise<readonly string[]> {
  const claimed = await sql<{ readonly run_id: string }>`
    WITH due AS (
      SELECT r.id FROM runs r
      LEFT JOIN watch_checks w ON w.run_id = r.id
      WHERE r.status = 'waiting' AND r.wait_signal = ${signal} AND (w.due_at IS NULL OR w.due_at <= now())
      ORDER BY w.due_at NULLS FIRST, r.updated_at, r.id
      LIMIT ${limit}
      FOR UPDATE OF r SKIP LOCKED
    )
    INSERT INTO watch_checks (run_id, due_at)
    SELECT id, now() + make_interval(secs => ${seconds}) FROM due
    ON CONFLICT (run_id) DO UPDATE SET due_at = EXCLUDED.due_at WHERE watch_checks.due_at <= now()
    RETURNING run_id`.execute(open);
  return claimed.rows.map((row) => row.run_id);
}

/**
 * Claims a watch-wide sweep when it is due, pushing its next run `seconds` forward, so one worker runs it per interval however many workers watch; the first claim of a name makes its row.
 * @param database The typed database.
 * @param name The sweep, such as `kept_comments`.
 * @param seconds How long until it is due again.
 * @returns Whether this worker runs the sweep now, or the database failure.
 */
export function claimSweep(
  database: Database,
  name: string,
  seconds: number,
): Promise<Result<boolean, DatabaseFailure>> {
  return transaction(database, async (open) => {
    await sql`INSERT INTO watch_sweeps (name, due_at) VALUES (${name}, now()) ON CONFLICT (name) DO NOTHING`.execute(
      open,
    );
    const claimed = await sql<{ readonly name: string }>`
      UPDATE watch_sweeps s SET due_at = now() + make_interval(secs => ${seconds})
      WHERE s.name = (
        SELECT name FROM watch_sweeps WHERE name = ${name} AND due_at <= now() FOR UPDATE SKIP LOCKED
      )
      RETURNING s.name`.execute(open);
    return ok(claimed.rows.length > 0);
  });
}
