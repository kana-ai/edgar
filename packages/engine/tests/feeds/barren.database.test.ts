import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ProjectId, RunId } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { pauseBarrenFeeds } from '../../src/feeds/barren';
import { placeRun, seedProject, seedRun } from '../seed';

const fresh: { current?: FreshDatabase } = {};

/**
 * The test database, once beforeAll made it.
 * @returns The fresh database.
 */
function database(): FreshDatabase['database'] {
  if (fresh.current === undefined) throw new Error('beforeAll did not run');
  return fresh.current.database;
}

beforeAll(async () => {
  fresh.current = await freshDatabase();
});

afterAll(async () => {
  await fresh.current?.drop();
});

const start = Date.parse('2099-03-01T12:00:00.000Z');

/** How a test feed is set up: how many cards in a row that changed nothing pause it, and whether it is paused or archived. */
interface FeedShape {
  readonly limit?: number;
  readonly paused?: boolean;
  readonly archived?: boolean;
}

/** A seeded feed: its id, project and project slug. */
interface SeededFeed {
  readonly feed: string;
  readonly project: ProjectId;
  readonly slug: string;
}

/**
 * Seeds a feed of the logs mount in a new project.
 * @param shape The feed's setting and state.
 * @returns The feed, its project and the project's slug.
 */
async function seedFeed(shape: FeedShape): Promise<SeededFeed> {
  const project = await seedProject(database());
  const settings = {
    workflow: 'card.to-pr',
    tracker: 'none',
    ...(shape.limit === undefined ? {} : { pause_after_nothing: shape.limit }),
  };
  const feed = await database()
    .insertInto('feeds')
    .values({
      project_id: project,
      extension: 'logs',
      name: 'incidents',
      settings: jsonb(settings),
      poll_seconds: 60,
      status: shape.paused === true ? 'paused' : 'active',
      created_at: new Date(start - 86_400_000),
      archived_at: shape.archived === true ? new Date(start) : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const row = await database()
    .selectFrom('projects')
    .select('slug')
    .where('id', '=', project)
    .executeTakeFirstOrThrow();
  return { feed: feed.id, project, slug: row.slug };
}

/**
 * Stores one card of a feed and the run it started, ended as given; each card ends a minute after the one before.
 * @param seeded The feed.
 * @param status How the run ended, or running for one that goes on.
 * @param minute When it ended, in minutes after the start.
 * @returns The run's id and when it ended.
 */
async function seedCard(
  seeded: SeededFeed,
  status: 'succeeded' | 'failed' | 'cancelled' | 'running',
  minute: number,
): Promise<{ readonly run: RunId; readonly ended: string }> {
  const run = await seedRun(database(), seeded.project);
  await placeRun(database(), run, status);
  const ended = new Date(start + minute * 60_000);
  if (status !== 'running')
    await database()
      .updateTable('runs')
      .set({ finished_at: ended })
      .where('id', '=', run)
      .execute();
  await database()
    .insertInto('feed_items')
    .values({
      feed_id: seeded.feed,
      upstream_id: `incident-${crypto.randomUUID()}`,
      upstream_version: '1',
      author_id: 'logs:service',
      trust: 'team',
      title: 'incident',
      body: 'incident',
      run_id: run,
    })
    .execute();
  return { run, ended: ended.toISOString() };
}

/**
 * Reads a feed's status and the pause notices queued for it.
 * @param feed The feed's id.
 * @returns Its status and its notices' dedupe keys and summaries.
 */
async function stateOf(feed: string) {
  const row = await database()
    .selectFrom('feeds')
    .select('status')
    .where('id', '=', feed)
    .executeTakeFirstOrThrow();
  const notices = await database()
    .selectFrom('outbox')
    .select(['dedupe_key', 'payload'])
    .where('dedupe_key', 'like', `health:nothing:${feed}:%`)
    .orderBy('id')
    .execute();
  return { status: row.status, notices };
}

/**
 * Runs the check and expects it to succeed.
 * @returns Once checked.
 */
async function check(): Promise<void> {
  expect(await pauseBarrenFeeds(database())).toEqual({ ok: true, value: undefined });
}

describe('pauseBarrenFeeds', () => {
  test('pauses a feed whose last cards in a row changed nothing, and tells people once', async () => {
    const seeded = await seedFeed({ limit: 3 });
    await seedCard(seeded, 'succeeded', 0);
    await seedCard(seeded, 'failed', 1);
    await seedCard(seeded, 'cancelled', 2);
    const newest = await seedCard(seeded, 'failed', 3);
    await seedCard(seeded, 'running', 4);
    await check();
    await check();
    expect(await stateOf(seeded.feed)).toEqual({
      status: 'paused',
      notices: [
        {
          dedupe_key: `health:nothing:${seeded.feed}:${newest.ended}`,
          payload: {
            kind: 'health',
            state: 'unhealthy',
            summary: `EDGAR paused the logs feed incidents of project ${seeded.slug}: its last 3 cards changed nothing. Check what it reads, then run edgar feeds resume ${seeded.slug} logs.`,
          },
        },
      ],
    });
    expect(
      await database()
        .selectFrom('feeds')
        .select(['paused_by', 'pause_reason'])
        .where('id', '=', seeded.feed)
        .executeTakeFirstOrThrow(),
    ).toEqual({ paused_by: null, pause_reason: 'Its last 3 cards changed nothing.' });
  });

  test('leaves a feed alone while a card in its last ones changed something, or it has too few', async () => {
    const broken = await seedFeed({ limit: 3 });
    await seedCard(broken, 'failed', 0);
    await seedCard(broken, 'succeeded', 1);
    await seedCard(broken, 'failed', 2);
    await seedCard(broken, 'cancelled', 3);
    const young = await seedFeed({ limit: 3 });
    await seedCard(young, 'failed', 0);
    await seedCard(young, 'failed', 1);
    await seedCard(young, 'running', 2);
    await check();
    for (const seeded of [broken, young])
      expect(await stateOf(seeded.feed)).toEqual({ status: 'active', notices: [] });
  });

  test('reads a card by the newest run of its retries, so a retry that succeeded changed something', async () => {
    const seeded = await seedFeed({ limit: 2 });
    await seedCard(seeded, 'failed', 0);
    const retried = await seedCard(seeded, 'failed', 1);
    const first = await seedRun(database(), seeded.project);
    await database()
      .updateTable('runs')
      .set({ retry_of: retried.run, retry_from_stage: 1 })
      .where('id', '=', first)
      .execute();
    await placeRun(database(), first, 'failed');
    const second = await seedRun(database(), seeded.project);
    await database()
      .updateTable('runs')
      .set({ retry_of: first, retry_from_stage: 1 })
      .where('id', '=', second)
      .execute();
    await placeRun(database(), second, 'succeeded');
    await check();
    expect(await stateOf(seeded.feed)).toEqual({ status: 'active', notices: [] });
  });

  test('a feed a person resumed counts only the cards that ended after the ones that paused it', async () => {
    const seeded = await seedFeed({ limit: 2 });
    await seedCard(seeded, 'failed', 0);
    const first = await seedCard(seeded, 'failed', 1);
    await check();
    await database()
      .updateTable('feeds')
      .set({ status: 'active' })
      .where('id', '=', seeded.feed)
      .execute();
    await seedCard(seeded, 'failed', 2);
    await check();
    expect((await stateOf(seeded.feed)).status).toBe('active');
    const second = await seedCard(seeded, 'cancelled', 3);
    await check();
    const state = await stateOf(seeded.feed);
    expect([state.status, state.notices.map((notice) => notice.dedupe_key)]).toEqual([
      'paused',
      [
        `health:nothing:${seeded.feed}:${first.ended}`,
        `health:nothing:${seeded.feed}:${second.ended}`,
      ],
    ]);
  });

  test('never pauses a feed that sets no limit, is paused already or is archived', async () => {
    const shapes: readonly FeedShape[] = [
      {},
      { limit: 1, paused: true },
      { limit: 1, archived: true },
    ];
    const seeded = await Promise.all(shapes.map((shape) => seedFeed(shape)));
    for (const feed of seeded) await seedCard(feed, 'failed', 0);
    await check();
    expect(
      (await Promise.all(seeded.map((feed) => stateOf(feed.feed)))).map((state) => state.notices),
    ).toEqual([[], [], []]);
    expect((await stateOf(seeded[0]?.feed ?? '')).status).toBe('active');
  });
});
