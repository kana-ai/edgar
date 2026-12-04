import { runId, type FeedItem, type RunId, type Trust } from '@edgar/core';
import { jsonb, type DatabaseTransaction, type JsonValue } from '@edgar/database';
import { sql } from 'kysely';
import { runMoves } from '../machine/run';
import { leftSince, stale } from './family';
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
  const same = versions.filter((each) => each.title === item.title && each.body === item.body);
  if (!versions.some((each) => each.run_id === run && same.includes(each))) return false;
  if (await leftSince(open, place.storedBy, item, row.created_at)) return false;
  const worked = new Set(same.map((each) => each.run_id)).size;
  return !stale(row.finished_at, worked, new Date());
}

/**
 * Finds the run a batched finding belongs to: the run an earlier version of it already went into, while that run takes it (`takes`); or else the unfinished run that already fixes every one of its fix targets (`joinTarget`); or else the project's batch of its kind that still waits, was never claimed and has room, which takes it as one more card, since a run that was claimed and requeued already began its steps; or else a new batch, which is a later run of the finding when an earlier version went into one.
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
  const fixing = await joinTarget(open, place, {
    targets: finding.item.targets,
    rider: finding.rider,
    trust: 'team',
    room: batching.max - 1,
  });
  if (fixing !== undefined) return { kind: 'joined', run: fixing };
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
  if (found === undefined) return { kind: 'new', again: before !== null };
  await ride(open, found.id, finding.rider);
  return { kind: 'joined', run: runId.parse(found.id) };
}

/**
 * Adds a finding to a run as one more card it carries.
 * @param open The page's transaction.
 * @param run The run, locked by the caller.
 * @param rider The finding, as a run carries it.
 * @returns Once it is added.
 */
async function ride(open: DatabaseTransaction, run: string, rider: JsonValue): Promise<void> {
  await sql`UPDATE runs SET input = jsonb_set(input, '{riders}', coalesce(input->'riders', '[]'::jsonb) || ${jsonb([rider])}) WHERE id = ${run}`.execute(
    open,
  );
}

/** A finding as a fix target join reads it: its fix targets, how a run carries it, its trust, and how many other cards a batch of its feed may carry, none when the feed does not batch. */
export interface TargetFinding {
  readonly targets: readonly string[] | undefined;
  readonly rider: JsonValue;
  readonly trust: Trust;
  readonly room: number;
}

/**
 * Finds the unfinished run of the project that already fixes every fix target of a finding, whichever feed or severity started it, so one dependency gets one run and one pull request. The oldest such run of the same trust that nobody asked to stop takes it: as one more card when it is a batch of the finding's own feed that was never claimed and has room, else only as a link from the finding's row, since a run of another feed writes back to another tracker and a run that began reads no new card. A finding with no fix target goes nowhere here.
 * shortcut: a finding a run only links is not told on its card or listed in the pull request; it closes upstream once the run's fix ships. Tell its card once people miss it.
 * @param open The page's transaction.
 * @param place The project and the feed it runs in.
 * @param finding Its fix targets, how a run carries it, its trust and its feed's batch room.
 * @returns The run that takes it, or undefined when none fixes all of its targets.
 */
export async function joinTarget(
  open: DatabaseTransaction,
  place: Pick<BatchPlace, 'projectId' | 'feed'>,
  finding: TargetFinding,
): Promise<RunId | undefined> {
  if (finding.targets === undefined || finding.targets.length === 0) return undefined;
  const fixing = await sql<{ readonly id: string; readonly rides: boolean }>`
    SELECT id, (status = 'pending' AND epoch = 0 AND settings ? 'batch'
        AND settings->>'feed' = ${place.feed}
        AND jsonb_array_length(coalesce(input->'riders', '[]'::jsonb)) < ${finding.room}) AS rides
    FROM runs
    WHERE project_id = ${place.projectId} AND status NOT IN ('succeeded', 'failed', 'cancelled')
      AND cancel_requested_at IS NULL AND input->>'trust' = ${finding.trust}
      AND (SELECT coalesce(jsonb_agg(target), '[]'::jsonb) FROM (
          SELECT jsonb_array_elements(coalesce(input->'item'->'targets', '[]'::jsonb)) AS target
          UNION ALL
          SELECT jsonb_array_elements(coalesce(rider->'targets', '[]'::jsonb))
          FROM jsonb_array_elements(coalesce(input->'riders', '[]'::jsonb)) AS rider
        ) fixed) @> ${jsonb([...finding.targets])}
    ORDER BY created_at, id
    LIMIT 1
    FOR UPDATE`.execute(open);
  const found = fixing.rows[0];
  if (found === undefined) return undefined;
  if (found.rides) await ride(open, found.id, finding.rider);
  return runId.parse(found.id);
}
