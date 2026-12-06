import { ok, type Result } from '@edgar/core';
import { transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { enqueueHealth } from '../delivery/notify';

/** A feed that stored nothing new for longer than its `silent_after_days`: its mount, name, project, days, and when its silence began. */
interface SilentFeed {
  readonly id: string;
  readonly extension: string;
  readonly name: string;
  readonly slug: string;
  readonly days: number;
  readonly since: Date;
}

/**
 * Says that a feed went silent and what to check.
 * @param feed The silent feed.
 * @returns The plain sentences people read.
 */
function silentText(feed: SilentFeed): string {
  const days = feed.days === 1 ? '1 day' : `${feed.days} days`;
  return `The ${feed.extension} feed ${feed.name} of project ${feed.slug} found no new item in ${days}. Check its credentials and the source it reads.`;
}

/**
 * Queues one unhealthy notice for each active feed that sets `silent_after_days` and stored no new item, version or comment for that many days, counted from its newest stored row, or from when it was made if it stored none; the time its silence began keys the notice, so it fires once per silence, and a new item starts the next one.
 * shortcut: the newest row of each watched feed is found without an index on `received_at`; add one when watched feeds hold many items.
 * @param database The typed database.
 * @param now The time now.
 * @returns Nothing once every silent feed is told, or the database failure.
 */
export async function noticeSilentFeeds(
  database: Database,
  now: Date,
): Promise<Result<void, DatabaseFailure>> {
  return transaction(database, async (open) => {
    const silent = await sql<SilentFeed>`
      SELECT s.id, s.extension, s.name, s.slug, s.days, s.since FROM (
        SELECT f.id, f.extension, f.name, p.slug, (f.settings->>'silent_after_days')::int AS days,
          coalesce((SELECT max(i.received_at) FROM feed_items i WHERE i.feed_id = f.id), f.created_at) AS since
        FROM feeds f JOIN projects p ON p.id = f.project_id
        WHERE f.archived_at IS NULL AND p.archived_at IS NULL AND f.status = 'active'
          AND f.settings->>'silent_after_days' IS NOT NULL
      ) s
      WHERE s.since < ${now}::timestamptz - make_interval(days => s.days)
      ORDER BY s.id`.execute(open);
    for (const feed of silent.rows)
      await enqueueHealth(open, {
        runId: null,
        dedupeKey: `health:silent:${feed.id}:${feed.since.toISOString()}`,
        event: 'feed_problem',
        state: 'unhealthy',
        summary: silentText(feed),
      });
    return ok(undefined);
  });
}
