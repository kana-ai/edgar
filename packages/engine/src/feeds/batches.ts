import { runId, type FeedItem, type RunId, type Trust } from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import type { FeedBatch, FeedSettings } from './sync';

/** The batch a finding goes into: its kind and the feed's batch settings. */
export interface Batching extends FeedBatch {
  readonly kind: string;
}

/** Where a finding's batch is looked for: the feed that stored it and its id there, and the project and feed whose runs it may join. */
export interface BatchPlace {
  readonly storedBy: string;
  readonly upstreamId: string;
  readonly projectId: string;
  readonly feed: string;
}

/**
 * The batch a finding may go into: only a team finding that names its kind, on a feed that batches.
 * @param settings The settings of the feed that runs it.
 * @param item The finding.
 * @param trust Whether its author is on the team.
 * @returns Its kind and the feed's batch settings, or undefined when it is worked alone.
 */
export function batchingOf(
  settings: FeedSettings,
  item: Pick<FeedItem, 'batch'>,
  trust: Trust,
): Batching | undefined {
  if (settings.batch === undefined || item.batch === undefined || trust !== 'team')
    return undefined;
  return { ...settings.batch, kind: item.batch };
}

/**
 * Finds the run a batched finding belongs to: the run an earlier version of it already went into, or else the project's batch of its kind that still waits, was never claimed and has room, which takes it as one more card; a run that was claimed and requeued already began its steps, so a new card would miss them.
 * shortcut: a batch whose run fails keeps all its cards; split them into runs of one card, worked alone for a day, once failed batches show up.
 * @param open The page's transaction.
 * @param place The feed that stored it and its id there, and the project and feed it runs in.
 * @param batching Its kind and the batch settings.
 * @param rider The finding as a run carries it.
 * @returns The run it went into, or undefined when a new batch should start.
 */
export async function joinBatch(
  open: DatabaseTransaction,
  place: BatchPlace,
  batching: Batching,
  rider: JsonValue,
): Promise<RunId | undefined> {
  const earlier = await open
    .selectFrom('feed_items')
    .select('run_id')
    .where('feed_id', '=', place.storedBy)
    .where('upstream_id', '=', place.upstreamId)
    .where('run_id', 'is not', null)
    .executeTakeFirst();
  if (earlier?.run_id !== undefined && earlier.run_id !== null) return runId.parse(earlier.run_id);
  const waiting = await sql<{ readonly id: string }>`
    SELECT id FROM runs
    WHERE project_id = ${place.projectId} AND status = 'pending' AND ready_at > now()
      AND cancel_requested_at IS NULL AND epoch = 0
      AND settings->>'feed' = ${place.feed} AND settings->>'batch' = ${batching.kind}
      AND jsonb_array_length(coalesce(input->'riders', '[]'::jsonb)) < ${batching.max - 1}
    ORDER BY created_at, id
    LIMIT 1
    FOR UPDATE`.execute(open);
  const found = waiting.rows[0];
  if (found === undefined) return undefined;
  await sql`UPDATE runs SET input = jsonb_set(input, '{riders}', coalesce(input->'riders', '[]'::jsonb) || ${jsonb([rider])}) WHERE id = ${found.id}`.execute(
    open,
  );
  return runId.parse(found.id);
}
