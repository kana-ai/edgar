import { ok, type Result } from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import { enqueueHealth } from '../delivery/notify';

/** A feed whose last cards in a row changed nothing, as many as its `pause_after_nothing`: its mount, name, project, the count, and when the newest of those runs ended. */
interface BarrenFeed {
  readonly id: string;
  readonly extension: string;
  readonly name: string;
  readonly slug: string;
  readonly cards: number;
  readonly newest: Date;
}

/**
 * Says that a feed was paused and how to turn it on again.
 * @param feed The paused feed.
 * @returns The plain sentences people read.
 */
function pausedText(feed: BarrenFeed): string {
  return `EDGAR paused the ${feed.extension} feed ${feed.name} of project ${feed.slug}: its last ${feed.cards} cards changed nothing. Check what it reads, then run edgar feeds resume ${feed.slug} ${feed.extension}.`;
}

/**
 * Pauses one feed whose last cards changed nothing, with EDGAR's reason and no member, and queues its notice.
 * @param open The check's transaction.
 * @param feed The feed.
 * @returns Once paused and told.
 */
async function pauseBarren(open: DatabaseTransaction, feed: BarrenFeed): Promise<void> {
  await open
    .updateTable('feeds')
    .set({
      status: 'paused',
      paused_by: null,
      paused_at: new Date(),
      pause_reason: `Its last ${feed.cards} cards changed nothing.`,
    })
    .where('id', '=', feed.id)
    .execute();
  await enqueueHealth(open, {
    runId: null,
    dedupeKey: `health:nothing:${feed.id}:${feed.newest.toISOString()}`,
    event: 'feed_problem',
    state: 'unhealthy',
    summary: pausedText(feed),
  });
}

/**
 * Pauses each active feed that sets `pause_after_nothing` once that many of its cards in a row ended without a change, read by the newest run of each card's retries, which ended any way but succeeded, and queues one unhealthy notice keyed by when the newest of those runs ended; after a person resumes it, only cards that ended later count, so it is not paused again for the same cards, even once retention deleted their runs.
 * @param database The typed database.
 * @returns Nothing once every such feed is paused and told, or the database failure.
 */
export async function pauseBarrenFeeds(database: Database): Promise<Result<void, DatabaseFailure>> {
  return transaction(database, async (open) => {
    const barren = await sql<BarrenFeed>`
      WITH RECURSIVE watched AS (
        SELECT f.id, f.extension, f.name, p.slug, (f.settings->>'pause_after_nothing')::int AS cards,
          (SELECT max(substr(o.dedupe_key, length('health:nothing:' || f.id || ':') + 1)::timestamptz)
            FROM outbox o WHERE o.dedupe_key LIKE 'health:nothing:' || f.id || ':%') AS since
        FROM feeds f JOIN projects p ON p.id = f.project_id
        WHERE f.archived_at IS NULL AND p.archived_at IS NULL AND f.status = 'active'
          AND f.settings ? 'pause_after_nothing'
      ),
      chain (feed, card, id) AS (
        SELECT DISTINCT i.feed_id, i.run_id, i.run_id FROM feed_items i JOIN watched w ON w.id = i.feed_id
          WHERE i.run_id IS NOT NULL
        UNION
        SELECT c.feed, c.card, r.id FROM runs r JOIN chain c ON r.retry_of = c.id
      ),
      cards AS (
        SELECT DISTINCT ON (c.feed, c.card) c.feed, r.status, r.finished_at
        FROM chain c JOIN runs r ON r.id = c.id
        ORDER BY c.feed, c.card, r.created_at DESC, r.id DESC
      )
      SELECT w.id, w.extension, w.name, w.slug, w.cards, last.newest FROM watched w
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS ended, max(e.finished_at) AS newest,
          bool_or(e.status = 'succeeded') AS changed
        FROM (
          SELECT c.status, c.finished_at FROM cards c
          WHERE c.feed = w.id AND c.finished_at IS NOT NULL
            AND (w.since IS NULL OR c.finished_at > w.since)
          ORDER BY c.finished_at DESC
          LIMIT w.cards
        ) e
      ) last
      WHERE last.ended = w.cards AND NOT last.changed
      ORDER BY w.id`.execute(open);
    for (const feed of barren.rows) await pauseBarren(open, feed);
    return ok(undefined);
  });
}
