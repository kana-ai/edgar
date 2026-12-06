import { ok, type Result } from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { enqueueHealth, notifierSubscriber } from '../delivery/notify';
import { notReplay } from '../store/replay';

/** The UTC hour from which a day's summary is queued. */
const summaryHour = 8;

/** The window a summary counts runs over, in milliseconds. */
const summaryWindow = 86_400_000;

/**
 * Counts how many runs of a status a summary saw.
 * @param counts The counts by status.
 * @param status The status.
 * @returns The count, 0 when none.
 */
function countOf(counts: ReadonlyMap<string, number>, status: string): number {
  return counts.get(status) ?? 0;
}

/**
 * Writes the summary of the runs created in the last 24 hours.
 * @param counts The counts by status.
 * @returns The plain sentences people read.
 */
function summaryText(counts: ReadonlyMap<string, number>): string {
  const started = [...counts.values()].reduce((total, count) => total + count, 0);
  const runs = started === 1 ? 'run' : 'runs';
  const ended = [
    `${countOf(counts, 'succeeded')} succeeded`,
    `${countOf(counts, 'failed')} failed`,
    `${countOf(counts, 'cancelled')} cancelled`,
  ].join(', ');
  const going = ['pending', 'claimed', 'running'].reduce(
    (total, status) => total + countOf(counts, status),
    0,
  );
  const open = [
    `${countOf(counts, 'parked')} waiting on a person`,
    `${countOf(counts, 'waiting')} waiting on an event`,
    `${going} still running`,
  ].join(', ');
  return `In the last 24 hours, ${started} ${runs} started: ${ended}; ${open}.`;
}

/**
 * Queues one summary of the last 24 hours of runs, replays left out, per UTC day, from 08:00 UTC; whichever worker gets there first queues it, the day's dedupe key keeps it once, and a day already queued counts nothing again.
 * @param database The typed database.
 * @param now The time now.
 * @returns Nothing once queued or not yet due, or the database failure.
 */
export async function summarizeDay(
  database: Database,
  now: Date,
): Promise<Result<void, DatabaseFailure>> {
  if (now.getUTCHours() < summaryHour) return ok(undefined);
  const dedupeKey = `health:daily:${now.toISOString().slice(0, 10)}`;
  return transaction(database, async (open) => {
    const queued = await open
      .selectFrom('outbox')
      .select('id')
      .where('subscriber', '=', notifierSubscriber)
      .where('dedupe_key', '=', dedupeKey)
      .executeTakeFirst();
    if (queued !== undefined) return ok(undefined);
    const rows = await open
      .selectFrom('runs')
      .select(['status', sql<number>`count(*)::int`.as('count')])
      .where('created_at', '>', new Date(now.getTime() - summaryWindow))
      .where('created_at', '<=', now)
      .where(notReplay('runs'))
      .groupBy('status')
      .execute();
    await enqueueHealth(open, {
      runId: null,
      dedupeKey,
      event: 'other',
      state: 'daily',
      summary: summaryText(new Map(rows.map((row) => [row.status, row.count]))),
    });
    return ok(undefined);
  });
}
