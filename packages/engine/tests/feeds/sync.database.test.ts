import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok, type ProjectId } from '@edgar/core';
import { transaction } from '@edgar/database';
import { freshDatabase, type FreshDatabase } from '@edgar/database/harness';
import { sql } from 'kysely';
import { syncFeeds, type FeederEntry, type ProjectFeeders } from '../../src/feeds/sync';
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

/**
 * A feeder entry with defaults filled.
 * @param overrides The fields that differ.
 * @returns The entry.
 */
function entry(overrides: Partial<FeederEntry> = {}): FeederEntry {
  return {
    mount: 'cards',
    name: 'cards',
    poll_seconds: 60,
    workflow: 'test.flow',
    tracker: 'none',
    ...overrides,
  };
}

/**
 * Syncs the given projects in a transaction of its own.
 * @param projects The projects and their feeders.
 * @returns What the sync changed.
 */
async function sync(projects: readonly ProjectFeeders[]) {
  const synced = await transaction(database(), async (open) => ok(await syncFeeds(open, projects)));
  if (!synced.ok) throw new Error('the sync failed', { cause: synced.error });
  return synced.value;
}

/**
 * Reads a project's feeds with their cursors.
 * @param project The project.
 * @returns Each feed's name, mount, settings, interval, whether it is archived, and whether it has a cursor.
 */
async function feedsOf(project: ProjectId) {
  const rows = await database()
    .selectFrom('feeds')
    .leftJoin('cursors', 'cursors.feed_id', 'feeds.id')
    .select([
      'feeds.name',
      'feeds.extension',
      'feeds.settings',
      'feeds.poll_seconds',
      'feeds.archived_at',
      'cursors.version',
    ])
    .where('feeds.project_id', '=', project)
    .orderBy('feeds.created_at')
    .execute();
  return rows.map((row) => ({
    name: row.name,
    extension: row.extension,
    settings: row.settings,
    poll: row.poll_seconds,
    archived: row.archived_at !== null,
    cursor: row.version,
  }));
}

describe('syncFeeds', () => {
  test('creates a feed with a cursor for each feeder, holding only the workflow and tracker', async () => {
    const project = await seedProject(database());
    const tally = await sync([
      { projectId: project, feeders: [entry(), entry({ name: 'issues', mount: 'forge' })] },
    ]);
    expect(tally).toMatchObject({ created: 2, updated: 0 });
    expect(await feedsOf(project)).toEqual([
      {
        name: 'cards',
        extension: 'cards',
        settings: { workflow: 'test.flow', tracker: 'none' },
        poll: 60,
        archived: false,
        cursor: 1,
      },
      {
        name: 'issues',
        extension: 'forge',
        settings: { workflow: 'test.flow', tracker: 'none' },
        poll: 60,
        archived: false,
        cursor: 1,
      },
    ]);
  });

  test('keeps a feeder trusted with its incidents in the feed settings, and updates it when the trust changes', async () => {
    const project = await seedProject(database());
    await sync([{ projectId: project, feeders: [entry({ trust: 'team' })] }]);
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none', trust: 'team' },
    ]);
    const tally = await sync([{ projectId: project, feeders: [entry({ trust: 'authors' })] }]);
    expect(tally).toEqual({ created: 0, updated: 1, archived: 0 });
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none' },
    ]);
  });

  test('keeps the author starts a feeder counts as the team in the feed settings, and drops them when it names none', async () => {
    const project = await seedProject(database());
    await sync([{ projectId: project, feeders: [entry({ team_authors: ['user:'] })] }]);
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none', team_authors: ['user:'] },
    ]);
    await sync([{ projectId: project, feeders: [entry()] }]);
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none' },
    ]);
  });

  test('keeps the states a feeder moves its cards to in the feed settings, and drops them when the feeder no longer sets them', async () => {
    const project = await seedProject(database());
    const statuses = { working: 'In Progress', testing: 'In Testing' };
    await sync([{ projectId: project, feeders: [entry({ statuses })] }]);
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none', statuses },
    ]);
    const tally = await sync([{ projectId: project, feeders: [entry()] }]);
    expect(tally).toEqual({ created: 0, updated: 1, archived: 0 });
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none' },
    ]);
  });

  test('keeps how a feeder batches its findings in the feed settings', async () => {
    const project = await seedProject(database());
    const batch = { max: 8, wait_minutes: 15 };
    await sync([{ projectId: project, feeders: [entry({ batch })] }]);
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none', batch },
    ]);
  });

  test('keeps how many days a feeder may read nothing and how many cards may change nothing in the feed settings, and drops them when unset', async () => {
    const project = await seedProject(database());
    await sync([
      { projectId: project, feeders: [entry({ silent_after_days: 30, pause_after_nothing: 5 })] },
    ]);
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none', silent_after_days: 30, pause_after_nothing: 5 },
    ]);
    const tally = await sync([{ projectId: project, feeders: [entry()] }]);
    expect(tally).toEqual({ created: 0, updated: 1, archived: 0 });
    expect((await feedsOf(project)).map((feed) => feed.settings)).toEqual([
      { workflow: 'test.flow', tracker: 'none' },
    ]);
  });

  test('archives a renamed feeder and creates a new feed under its new name', async () => {
    const project = await seedProject(database());
    await sync([{ projectId: project, feeders: [entry()] }]);
    const tally = await sync([{ projectId: project, feeders: [entry({ name: 'team-cards' })] }]);
    expect(tally).toEqual({ created: 1, updated: 0, archived: 1 });
    expect((await feedsOf(project)).map((feed) => [feed.name, feed.archived])).toEqual([
      ['cards', true],
      ['team-cards', false],
    ]);
  });

  test('rewrites changed settings in place, archives a feeder whose mount changed, and changes nothing on a repeat', async () => {
    const project = await seedProject(database());
    await sync([{ projectId: project, feeders: [entry(), entry({ name: 'issues' })] }]);
    const changed = [
      entry({ poll_seconds: 300, tracker: 'private-cards' }),
      entry({ name: 'issues', mount: 'forge' }),
    ];
    const first = await sync([{ projectId: project, feeders: changed }]);
    const repeat = await sync([{ projectId: project, feeders: changed }]);
    expect({ first, repeat }).toEqual({
      first: { created: 1, updated: 1, archived: 1 },
      repeat: { created: 0, updated: 0, archived: 0 },
    });
    expect(
      (await feedsOf(project))
        .filter((feed) => !feed.archived)
        .map((feed) => [feed.name, feed.extension, feed.poll, feed.settings]),
    ).toEqual([
      ['cards', 'cards', 300, { workflow: 'test.flow', tracker: 'private-cards' }],
      ['issues', 'forge', 60, { workflow: 'test.flow', tracker: 'none' }],
    ]);
  });

  test('archives the feeds of a feeder that left the configuration', async () => {
    const project = await seedProject(database());
    await sync([{ projectId: project, feeders: [entry()] }]);
    const others = await database()
      .selectFrom('feeds')
      .select('id')
      .where('archived_at', 'is', null)
      .where('project_id', '<>', project)
      .execute();
    const tally = await sync([{ projectId: project, feeders: [] }]);
    expect(tally.archived).toBe(1 + others.length);
    expect((await feedsOf(project)).map((feed) => feed.archived)).toEqual([true]);
  });

  test('moves the cursor of an archived feed out of the claim range for good', async () => {
    const project = await seedProject(database());
    await sync([{ projectId: project, feeders: [entry()] }]);
    await sync([{ projectId: project, feeders: [] }]);
    const due = await sql<{ readonly due: string }>`
      SELECT c.due_at::text AS due FROM cursors c JOIN feeds f ON f.id = c.feed_id
      WHERE f.project_id = ${project}`.execute(database());
    expect(due.rows).toEqual([{ due: 'infinity' }]);
  });

  test('locks the feeds without blocking an item insert, which only needs the feed key', async () => {
    const project = await seedProject(database());
    await sync([{ projectId: project, feeders: [entry()] }]);
    const feed = await database()
      .selectFrom('feeds')
      .select('id')
      .where('project_id', '=', project)
      .where('archived_at', 'is', null)
      .executeTakeFirstOrThrow();
    const locked = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const holding = transaction(database(), async (open) => {
      await syncFeeds(open, [{ projectId: project, feeders: [entry()] }]);
      locked.resolve();
      await done.promise;
      return ok(undefined);
    });
    await locked.promise;
    const inserted = await transaction(database(), async (open) => {
      await sql`SET LOCAL lock_timeout = '2s'`.execute(open);
      await open
        .insertInto('feed_items')
        .values({
          feed_id: feed.id,
          upstream_id: 'c-1',
          upstream_version: 'v1',
          author_id: 'author-team',
          trust: 'team',
          title: 'Card c-1',
          body: 'Please fix it.',
        })
        .execute();
      return ok(undefined);
    });
    done.resolve();
    await holding;
    expect(inserted).toEqual(ok(undefined));
  });
});
