import type { RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';

/**
 * Reads, inside a query, when a person last sent a run back to a stage; what the run told before then is about a stop it has left. A new version that adopts the run is no such return.
 * @param run The run.
 * @returns The time, or minus infinity for a run never sent back.
 */
export function lastReturn(run: string): RawBuilder<Date> {
  return sql<Date>`coalesce((
    SELECT max(e.at) FROM step_events e
    WHERE e.run_id = ${run} AND e.type = 'run_resumed' AND e.data->>'stage' IS NOT NULL
  ), '-infinity'::timestamptz)`;
}

/**
 * Keys what a run tells when it stops, so it is told once, and once more after each time a person sent it back.
 * @param open The transaction that stops the run.
 * @param run The run.
 * @param name What is told.
 * @returns The dedupe key.
 */
export async function stopKey(
  open: DatabaseTransaction,
  run: RunId,
  name: 'ended' | 'requester-ended',
): Promise<string> {
  const returns = await open
    .selectFrom('step_events')
    .select(sql<number>`count(*)::int`.as('times'))
    .where('run_id', '=', run)
    .where('type', '=', 'run_resumed')
    .where(sql`data->>'stage'`, 'is not', null)
    .executeTakeFirstOrThrow();
  return returns.times === 0 ? `${run}:${name}` : `${run}:${name}:${returns.times}`;
}
