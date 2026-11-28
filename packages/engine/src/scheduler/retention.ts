import { err, ok, type Problem, type Problems, type Result } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { sql } from 'kysely';

/** How long finished runs are kept: whole days, or forever. */
export type RetentionDays = number | 'forever';

/** Reads the workspace's retention setting afresh, so a change takes effect on the next pass. */
export type ReadRetention = () => Promise<Result<RetentionDays, Problems>>;

/** What one retention pass needs: the setting's reader, the runs one transaction deletes, the most transactions one pass runs, and the stop. */
export interface RetentionOptions {
  readonly read: ReadRetention;
  readonly batch: number;
  readonly maxBatches: number;
  readonly signal: AbortSignal;
}

/**
 * One retention pass: rereads the setting, then deletes finished runs older than it, with everything they recorded, one batch per transaction until a batch comes back short or the pass reaches its bound; "forever" deletes nothing.
 * @param database The typed database.
 * @param options The reader, the batch size, the bound and the stop.
 * @returns How many runs were deleted, or the problem that stopped the pass.
 */
export async function purgeExpired(
  database: Database,
  options: RetentionOptions,
): Promise<Result<{ readonly purged: number }, Problem>> {
  const days = await options.read();
  if (!days.ok) {
    const first = days.error[0];
    if (first === undefined)
      throw new Error('reading the retention setting failed without a problem');
    return err(first);
  }
  if (days.value === 'forever') return ok({ purged: 0 });
  const cutoff = sql<Date>`now() - make_interval(days => ${days.value})`;
  const tally = { purged: 0 };
  for (let batch = 0; batch < options.maxBatches && !options.signal.aborted; batch += 1) {
    const deleted = await transaction(database, async (open) => {
      const result = await sql<{
        purged: number;
      }>`SELECT purge_finished_runs(${cutoff}, ${options.batch}) AS purged`.execute(open);
      return ok(result.rows[0]?.purged ?? 0);
    });
    if (!deleted.ok) return deleted;
    tally.purged += deleted.value;
    if (deleted.value < options.batch) break;
  }
  return ok(tally);
}
