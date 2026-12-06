import { runId, type FeedItem, type RunId, type Trust } from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { runMoves } from '../machine/run';
import { leftSince, stale } from './family';
import { feedHome } from './moves';
import type { FeedBatch, FeedSettings } from './sync';
import { sameText } from './text';

/** The batch a finding goes into: its kind and the feed's batch settings. */
export interface Batching extends FeedBatch {
  readonly kind: string;
}

/** Where a finding's batch is looked for: the feed that stored it and its id there, the project whose runs it may join, and the feed they run under with the project that owns it. */
export interface BatchPlace {
  readonly storedBy: string;
  readonly upstreamId: string;
  readonly projectId: string;
  readonly feed: string;
  readonly home: string;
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

/** What a batched finding goes into: the run it joins, or a new batch, which is a later run of the finding when it was worked before. */
export type Joined =
  | { readonly kind: 'joined'; readonly run: RunId }
  | { readonly kind: 'new'; readonly again: boolean };

/** The parts of a finding's version that tell whether it came back and what it fixes: its id, its author, its fix targets and its cleaned text. */
type Finding = Pick<
  FeedItem,
  'upstreamId' | 'assignedToEdgar' | 'request' | 'author' | 'targets'
> & {
  readonly title: string;
  readonly body: string;
};

/**
 * Tells whether the run an earlier version of a finding went into still takes this version: it has not ended, or it ended and the finding came back with the same text before its one recheck is due (`stale`) and was not closed since.
 * @param open The page's transaction.
 * @param place The feed that stored it and its id there.
 * @param run The run the earlier version went into.
 * @param item This version.
 * @returns True when that run takes it.
 */
async function takes(
  open: DatabaseTransaction,
  place: BatchPlace,
  run: string,
  item: Finding,
): Promise<boolean> {
  const row = await open
    .selectFrom('runs')
    .select(['status', 'created_at', 'finished_at'])
    .where('id', '=', run)
    .executeTakeFirst();
  if (row === undefined || runMoves[row.status].length > 0) return true;
  const versions = await open
    .selectFrom('feed_items')
    .select(['run_id', 'title', 'body'])
    .where('feed_id', '=', place.storedBy)
    .where('upstream_id', '=', place.upstreamId)
    .where('run_id', 'is not', null)
    .execute();
  const same = versions.filter((each) => sameText(each, item));
  if (!versions.some((each) => each.run_id === run && same.includes(each))) return false;
  if (await leftSince(open, place.storedBy, item, { id: run, created_at: row.created_at }))
    return false;
  const worked = new Set(same.map((each) => each.run_id)).size;
  return !stale(row.finished_at, worked, new Date());
}

/**
 * Tells whether a run already fixes every fix target of a finding: its own card's targets and those of each other card it carries hold them all.
 * @param targets The finding's fix targets.
 * @returns The condition on a row of runs, or undefined for a finding with none.
 */
function fixesAll(targets: readonly string[] | undefined) {
  if (targets === undefined || targets.length === 0) return undefined;
  return sql<boolean>`(SELECT coalesce(jsonb_agg(target), '[]'::jsonb) FROM (
      SELECT jsonb_array_elements(coalesce(input->'item'->'targets', '[]'::jsonb)) AS target
      UNION ALL
      SELECT jsonb_array_elements(coalesce(rider->'targets', '[]'::jsonb))
      FROM jsonb_array_elements(coalesce(input->'riders', '[]'::jsonb)) AS rider
    ) fixed) @> ${jsonb([...targets])}`;
}

/**
 * Finds the run a batched finding belongs to: the run an earlier version of it already went into, while that run takes it (`takes`); or else a batch of its feed that still waits, was never claimed and has room, which takes it as one more card, since a run that was claimed and requeued already began its steps: first one that already fixes every one of its fix targets (`fixesAll`), whatever its kind, so findings of one package at two severities share a change, else the oldest of its kind; or else a new batch, which is a later run of the finding when an earlier version went into one.
 * shortcut: a batch whose run fails keeps all its cards; split them into runs of one card, worked alone for a day, once failed batches show up.
 * @param open The page's transaction.
 * @param place The feed that stored it and its id there, and the project and feed it runs in.
 * @param batching Its kind and the batch settings.
 * @param finding The finding's version, cleaned, and as a run carries it.
 * @returns The run it went into, or a new batch, and whether it is a later run of the finding.
 */
export async function joinBatch(
  open: DatabaseTransaction,
  place: BatchPlace,
  batching: Batching,
  finding: { readonly item: Finding; readonly rider: JsonValue },
): Promise<Joined> {
  const earlier = await open
    .selectFrom('feed_items')
    .select('run_id')
    .where('feed_id', '=', place.storedBy)
    .where('upstream_id', '=', place.upstreamId)
    .where('run_id', 'is not', null)
    .orderBy('received_at', 'desc')
    .executeTakeFirst();
  const before = earlier?.run_id ?? null;
  if (before !== null && (await takes(open, place, before, finding.item)))
    return { kind: 'joined', run: runId.parse(before) };
  const fixes = fixesAll(finding.item.targets);
  const waiting = await sql<{ readonly id: string }>`
    SELECT id FROM runs AS runs
    WHERE project_id = ${place.projectId} AND ${feedHome('runs')} = ${place.home}::uuid
      AND status = 'pending' AND ready_at > now()
      AND cancel_requested_at IS NULL AND epoch = 0
      AND settings->>'feed' = ${place.feed} AND settings ? 'batch'
      AND (settings->>'batch' = ${batching.kind} OR ${fixes ?? sql`false`})
      AND jsonb_array_length(coalesce(input->'riders', '[]'::jsonb)) < ${batching.max - 1}
    ORDER BY ${fixes === undefined ? sql`` : sql`${fixes} DESC,`} created_at, id
    LIMIT 1
    FOR UPDATE`.execute(open);
  const found = waiting.rows[0];
  if (found === undefined) return { kind: 'new', again: before !== null };
  await sql`UPDATE runs SET input = jsonb_set(input, '{riders}', coalesce(input->'riders', '[]'::jsonb) || ${jsonb([finding.rider])}) WHERE id = ${found.id}`.execute(
    open,
  );
  return { kind: 'joined', run: runId.parse(found.id) };
}
