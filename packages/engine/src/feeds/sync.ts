import { isDeepStrictEqual } from 'node:util';
import type { ProjectId } from '@edgar/core';
import { jsonb, type DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';

/** A column a feeder may move its cards to: working on it, its pull request ready for review, waiting on a person, merged and waiting for the deploy, and deployed. */
export const cardStage = z.enum(['working', 'review', 'waiting', 'testing', 'done']);

/** A column a feeder may move its cards to. */
export type CardStage = z.infer<typeof cardStage>;

/** Who a move hands its card to: Edgar's own account again, on a card the same run handed to a person; the person who asked for the run, left alone when nobody is known; or that person, and nobody when none is known. */
const cardAssignee = z.enum(['edgar', 'requester', 'requester-or-nobody']);

/** Who a move hands its card to. */
export type CardAssignee = z.infer<typeof cardAssignee>;

/** A move that also hands its card over, which a flow owes as a status write in place of the bare stage: the stage, and who the card goes to. */
export const cardMove = z.strictObject({ stage: cardStage, assignee: cardAssignee });

/** The tracker state a feeder moves its cards to at each stage; a stage it does not name moves nothing. */
export type FeedStatuses = { readonly [stage in CardStage]?: string | undefined };

/** A `[[feeders]]` entry of a project file, defaults filled. */
export interface FeederEntry {
  readonly mount: string;
  readonly name: string;
  readonly poll_seconds: number;
  readonly workflow: string;
  readonly tracker: string;
  readonly trust?: 'authors' | 'team';
  readonly team_authors?: readonly string[] | undefined;
  readonly mentions?: readonly string[] | undefined;
  readonly silent_after_days?: number | undefined;
  readonly pause_after_nothing?: number | undefined;
  readonly statuses?: FeedStatuses | undefined;
  readonly batch?: FeedBatch | undefined;
  readonly label?: string | undefined;
}

/** One project's feeders, keyed by the project's row id. */
export interface ProjectFeeders {
  readonly projectId: ProjectId;
  readonly feeders: readonly FeederEntry[];
}

/** What a sync changed. */
export interface FeedSync {
  readonly created: number;
  readonly updated: number;
  readonly archived: number;
}

const stateName = z.string().min(1).max(200).optional();

/** The tracker state names a feed moves its cards to, by stage. */
export const feedStatuses = z.strictObject({
  working: stateName,
  review: stateName,
  waiting: stateName,
  testing: stateName,
  done: stateName,
});

/** How a feed batches its findings: how many cards one run may carry, and how many minutes a new batch waits for the rest of its sweep. */
const feedBatch = z.strictObject({
  max: z.int().min(2).max(20),
  wait_minutes: z.int().min(1).max(60),
});

/** How a feed batches its findings. */
export type FeedBatch = z.infer<typeof feedBatch>;

/** The settings a feed row holds: the workflow its items start, the mount write-back goes to, team when its incidents count as the team's, the starts of the author ids whose items count as the team's when it names some, the handles or words that make a comment a question for Edgar when they differ from the default, how many days it may store nothing new before people hear it went silent, how many of its cards in a row may change nothing before it is paused, the states it moves its cards to when it names some, how it batches findings when it does, and the label people see as the source of its findings, in place of the mount, when it sets one; never a secret. */
export const feedSettings = z.strictObject({
  workflow: z.string().min(1).max(100),
  tracker: z.string().min(1).max(63),
  trust: z.literal('team').optional(),
  team_authors: z.array(z.string().min(2).max(64)).min(1).max(5).optional(),
  mentions: z.array(z.string().min(1).max(100)).min(1).max(10).optional(),
  silent_after_days: z.int().min(1).max(365).optional(),
  pause_after_nothing: z.int().min(1).max(50).optional(),
  statuses: feedStatuses.optional(),
  batch: feedBatch.optional(),
  label: z.string().min(1).max(40).optional(),
});

/** The settings a feed row holds. */
export type FeedSettings = z.infer<typeof feedSettings>;

interface Wanted {
  readonly projectId: ProjectId;
  readonly entry: FeederEntry;
}

/**
 * The settings row of a feeder entry.
 * @param entry The entry.
 * @returns Its workflow, its tracker, its trust only when it is team, its team authors only when it names some, its mentions only when it names some, and its silence, its pause after cards that changed nothing, statuses, batch and label only when it sets them.
 */
function settingsOf(entry: FeederEntry): FeedSettings {
  return {
    workflow: entry.workflow,
    tracker: entry.tracker,
    ...(entry.trust === 'team' ? { trust: 'team' } : {}),
    ...(entry.team_authors === undefined ? {} : { team_authors: [...entry.team_authors] }),
    ...(entry.mentions === undefined || entry.mentions.length === 0
      ? {}
      : { mentions: [...entry.mentions] }),
    ...(entry.silent_after_days === undefined
      ? {}
      : { silent_after_days: entry.silent_after_days }),
    ...(entry.pause_after_nothing === undefined
      ? {}
      : { pause_after_nothing: entry.pause_after_nothing }),
    ...(entry.statuses === undefined ? {} : { statuses: { ...entry.statuses } }),
    ...(entry.batch === undefined ? {} : { batch: { ...entry.batch } }),
    ...(entry.label === undefined ? {} : { label: entry.label }),
  };
}

/**
 * Inserts a feed and its cursor, due at once.
 * @param open The sync's transaction.
 * @param wanted The project and its feeder entry.
 * @returns Once both rows exist.
 */
async function createFeed(open: DatabaseTransaction, wanted: Wanted): Promise<void> {
  const feed = await open
    .insertInto('feeds')
    .values({
      project_id: wanted.projectId,
      extension: wanted.entry.mount,
      name: wanted.entry.name,
      settings: jsonb(settingsOf(wanted.entry)),
      poll_seconds: wanted.entry.poll_seconds,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await open.insertInto('cursors').values({ feed_id: feed.id, position: null }).execute();
}

/**
 * Makes the feeds match the loaded workspace: new feeders get a feed, changed settings are rewritten, and a feeder that left or changed its mount has its feed archived with its cursor due never; a renamed feeder is a new feed.
 * @param open The reload's transaction.
 * @param projects Every project of the workspace with its feeders.
 * @returns How many feeds were created, updated and archived.
 */
export async function syncFeeds(
  open: DatabaseTransaction,
  projects: readonly ProjectFeeders[],
): Promise<FeedSync> {
  const wanted = new Map<string, Wanted>(
    projects.flatMap((project) =>
      project.feeders.map((entry) => [
        `${project.projectId} ${entry.name}`,
        { projectId: project.projectId, entry },
      ]),
    ),
  );
  const active = await open
    .selectFrom('feeds')
    .select(['id', 'project_id', 'extension', 'name', 'settings', 'poll_seconds'])
    .where('archived_at', 'is', null)
    .forNoKeyUpdate()
    .execute();
  const tally = { created: 0, updated: 0, archived: 0 };
  for (const row of active) {
    const key = `${row.project_id} ${row.name}`;
    const want = wanted.get(key);
    if (want === undefined || want.entry.mount !== row.extension) {
      await open
        .updateTable('feeds')
        .set({ archived_at: sql<Date>`now()` })
        .where('id', '=', row.id)
        .execute();
      await open
        .updateTable('cursors')
        .set({ due_at: sql<Date>`'infinity'` })
        .where('feed_id', '=', row.id)
        .execute();
      tally.archived += 1;
      continue;
    }
    wanted.delete(key);
    const settings = settingsOf(want.entry);
    if (row.poll_seconds === want.entry.poll_seconds && isDeepStrictEqual(row.settings, settings))
      continue;
    await open
      .updateTable('feeds')
      .set({ settings: jsonb(settings), poll_seconds: want.entry.poll_seconds })
      .where('id', '=', row.id)
      .execute();
    tally.updated += 1;
  }
  for (const want of wanted.values()) await createFeed(open, want);
  return { ...tally, created: wanted.size };
}
