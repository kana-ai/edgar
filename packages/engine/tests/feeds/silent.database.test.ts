import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ProjectId } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { noticeSilentFeeds } from '../../src/feeds/silent';
import { seedProject } from '../seed';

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

const now = new Date('2099-03-01T12:00:00.000Z');

/**
 * A time some days before now.
 * @param days How many days before.
 * @returns The time.
 */
function daysAgo(days: number): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

/** How a test feed is set up: its silence setting, when it was made, and whether it is paused or archived. */
interface FeedShape {
  readonly days?: number;
  readonly created: Date;
  readonly paused?: boolean;
  readonly archived?: boolean;
}

/**
 * Seeds a feed of the logs mount in a new project.
 * @param shape The feed's setting, creation time and state.
 * @returns The feed's id and its project's slug.
 */
async function seedFeed(
  shape: FeedShape,
): Promise<{ readonly feed: string; readonly slug: string }> {
  const project: ProjectId = await seedProject(database());
  const settings = {
    workflow: 'card.to-pr',
    tracker: 'none',
    ...(shape.days === undefined ? {} : { silent_after_days: shape.days }),
  };
  const feed = await database()
    .insertInto('feeds')
    .values({
      project_id: project,
      extension: 'logs',
      name: 'incidents',
      settings: jsonb(settings),
      poll_seconds: 60,
      created_at: shape.created,
      status: shape.paused === true ? 'paused' : 'active',
      archived_at: shape.archived === true ? shape.created : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const row = await database()
    .selectFrom('projects')
    .select('slug')
    .where('id', '=', project)
    .executeTakeFirstOrThrow();
  return { feed: feed.id, slug: row.slug };
}

/**
 * Stores one item of a feed, received at a given time.
 * @param feed The feed's id.
 * @param received When it was received.
 * @returns Once stored.
 */
async function seedItem(feed: string, received: Date): Promise<void> {
  await database()
    .insertInto('feed_items')
    .values({
      feed_id: feed,
      upstream_id: `incident-${crypto.randomUUID()}`,
      upstream_version: '1',
      author_id: 'logs:service',
      trust: 'team',
      title: 'incident',
      body: 'incident',
      received_at: received,
    })
    .execute();
}

/**
 * Reads the silence notices queued for a feed.
 * @param feed The feed's id.
 * @returns Their dedupe keys and payloads.
 */
async function noticesOf(feed: string) {
  return database()
    .selectFrom('outbox')
    .select(['dedupe_key', 'run_id', 'payload'])
    .where('dedupe_key', 'like', `health:silent:${feed}:%`)
    .orderBy('id')
    .execute();
}

/**
 * Runs the check at a time and expects it to succeed.
 * @param at The time of the check.
 * @returns Once checked.
 */
async function check(at: Date): Promise<void> {
  expect(await noticeSilentFeeds(database(), at)).toEqual({ ok: true, value: undefined });
}

describe('noticeSilentFeeds', () => {
  test('queues one unhealthy notice for a feed whose last item is older than its silence, however often it looks', async () => {
    const { feed, slug } = await seedFeed({ days: 30, created: daysAgo(90) });
    const last = daysAgo(31);
    await seedItem(feed, daysAgo(60));
    await seedItem(feed, last);
    await check(now);
    await check(new Date(now.getTime() + 600_000));
    expect(await noticesOf(feed)).toEqual([
      {
        dedupe_key: `health:silent:${feed}:${last.toISOString()}`,
        run_id: null,
        payload: {
          kind: 'health',
          state: 'unhealthy',
          summary: `The logs feed incidents of project ${slug} found no new item in 30 days. Check its credentials and the source it reads.`,
        },
      },
    ]);
  });

  test('tells a new silence again once a new item ended the last one', async () => {
    const { feed } = await seedFeed({ days: 1, created: daysAgo(10) });
    await seedItem(feed, daysAgo(5));
    await check(now);
    const later = daysAgo(2);
    await seedItem(feed, later);
    await check(now);
    expect((await noticesOf(feed)).map((row) => row.dedupe_key)).toEqual([
      `health:silent:${feed}:${daysAgo(5).toISOString()}`,
      `health:silent:${feed}:${later.toISOString()}`,
    ]);
  });

  test('counts a feed that never stored an item from when it was made', async () => {
    const created = daysAgo(8);
    const young = await seedFeed({ days: 7, created: daysAgo(6) });
    const { feed } = await seedFeed({ days: 7, created });
    await check(now);
    expect(await noticesOf(young.feed)).toEqual([]);
    expect((await noticesOf(feed)).map((row) => row.dedupe_key)).toEqual([
      `health:silent:${feed}:${created.toISOString()}`,
    ]);
  });

  test('tells nothing for a feed that read lately, sets no silence, or is paused or archived', async () => {
    const recent = await seedFeed({ days: 30, created: daysAgo(90) });
    await seedItem(recent.feed, daysAgo(29));
    const unwatched = await seedFeed({ created: daysAgo(400) });
    const paused = await seedFeed({ days: 30, created: daysAgo(90), paused: true });
    const archived = await seedFeed({ days: 30, created: daysAgo(90), archived: true });
    await check(now);
    for (const seeded of [recent, unwatched, paused, archived])
      expect(await noticesOf(seeded.feed)).toEqual([]);
  });
});
