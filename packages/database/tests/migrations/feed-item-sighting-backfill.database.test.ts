import { afterAll, describe, expect, test } from 'bun:test';
import { sql, type Kysely } from 'kysely';
import { freshDatabase } from '../../src/harness';
import { migrateDown, migrateToLatest, openMigrationDatabase } from '../../src/migrate/run';

const fresh = await freshDatabase();
const owner = openMigrationDatabase(fresh.url);

afterAll(async () => {
  await owner.destroy();
  await fresh.drop();
});

/**
 * Reverts migrations, newest first, until the one named is undone, so migrations added after it do not move the test's starting point.
 * @param database The migration connection.
 * @param name The migration to revert.
 * @returns Whether it was reverted.
 */
async function revertThrough(database: Kysely<unknown>, name: string): Promise<boolean> {
  for (;;) {
    const reverted = await migrateDown(database);
    if (!reverted.ok || reverted.value.length === 0) return false;
    if (reverted.value.includes(name)) return true;
  }
}

/**
 * Stores one item on a feed as a release before 0053 did, with no sighting columns.
 * @param feed The feed.
 * @param item Its upstream id and version, its author and its text.
 */
async function storeOld(
  feed: string,
  item: {
    readonly id: string;
    readonly version: string;
    readonly author: string;
    readonly body: string;
  },
): Promise<void> {
  await sql`
    INSERT INTO feed_items (feed_id, upstream_id, upstream_version, author_id, trust, title, body, received_at)
    VALUES (${feed}, ${item.id}, ${item.version}, ${item.author}, 'outside', 'Incident', ${item.body},
      '2026-11-30T12:00:00Z')`.execute(owner);
}

describe('0055_feed_item_sighting_backfill', () => {
  test('fills in the sightings of log incidents stored before 0053, and only theirs', async () => {
    expect(await revertThrough(owner, '0055_feed_item_sighting_backfill')).toBe(true);
    const project = await sql<{ id: string }>`
      INSERT INTO projects (slug, name, path, config_digest) VALUES ('acme', 'Acme', 'acme', 'd')
      RETURNING id`.execute(owner);
    const feed = await sql<{ id: string }>`
      INSERT INTO feeds (project_id, extension, name, settings, poll_seconds)
      VALUES (${project.rows[0]?.id ?? ''}, 'google-cloud-logging', 'incidents', '{}', 60)
      RETURNING id`.execute(owner);
    const feedId = feed.rows[0]?.id ?? '';
    await storeOld(feedId, {
      id: '0f1e2d3c4b5a6978-1764590400',
      version: '2026-12-01T13:02:08.000Z',
      author: 'logs:google-cloud-logging',
      body: 'Log incident from google-cloud-logging, service api, severity ERROR.\nSeen 306 times from 2026-12-01T12:00:00.000Z to 2026-12-01T13:02:08.000Z.',
    });
    await storeOld(feedId, {
      id: 'aaaabbbbccccdddd-1764590400',
      version: 'not a time',
      author: 'logs:google-cloud-logging',
      body: 'A text that never says how often.',
    });
    await storeOld(feedId, {
      id: 'PLAT-418',
      version: '2026-12-01T13:02:08.000Z',
      author: 'user:ada',
      body: 'Seen 4 times from the report.',
    });
    expect((await migrateToLatest(owner)).ok).toBe(true);
    const rows = await sql<{
      upstream_id: string;
      fingerprint: string | null;
      seen_count: number | null;
      first_seen_at: Date | null;
      last_seen_at: Date | null;
    }>`
      SELECT upstream_id, fingerprint, seen_count, first_seen_at, last_seen_at
      FROM feed_items ORDER BY upstream_id COLLATE "C"`.execute(owner);
    expect(rows.rows).toEqual([
      {
        upstream_id: '0f1e2d3c4b5a6978-1764590400',
        fingerprint: '0f1e2d3c4b5a6978',
        seen_count: 306,
        first_seen_at: new Date('2025-12-01T12:00:00.000Z'),
        last_seen_at: new Date('2026-12-01T13:02:08.000Z'),
      },
      {
        upstream_id: 'PLAT-418',
        fingerprint: null,
        seen_count: null,
        first_seen_at: null,
        last_seen_at: null,
      },
      {
        upstream_id: 'aaaabbbbccccdddd-1764590400',
        fingerprint: 'aaaabbbbccccdddd',
        seen_count: 1,
        first_seen_at: new Date('2025-12-01T12:00:00.000Z'),
        last_seen_at: new Date('2026-11-30T12:00:00.000Z'),
      },
    ]);
  });
});
