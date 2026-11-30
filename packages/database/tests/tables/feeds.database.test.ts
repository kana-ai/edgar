import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase, runStatement } from '../../src/harness';
import { jsonb } from '../../src/postgres/pool';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(fresh.drop);

const project = await database
  .insertInto('projects')
  .values({ slug: 'web', name: 'Web', path: 'projects/web', config_digest: 'd' })
  .returning('id')
  .executeTakeFirstOrThrow();

const feed = await database
  .insertInto('feeds')
  .values({
    project_id: project.id,
    extension: 'tracker',
    name: 'cards',
    settings: jsonb({ workflow: 'card.flow', tracker: 'none' }),
    poll_seconds: 60,
  })
  .returning('id')
  .executeTakeFirstOrThrow();

await database.insertInto('cursors').values({ feed_id: feed.id, position: null }).execute();

await database
  .insertInto('feed_items')
  .values({
    feed_id: feed.id,
    upstream_id: 'card-1',
    upstream_version: 'v1',
    author_id: 'author-1',
    trust: 'team',
    title: 'A card',
    body: 'Body',
  })
  .execute();

const f = feed.id;
const p = project.id;

/**
 * Inserts a feed item with the given title and body.
 * @param title The title.
 * @param body The body.
 * @returns The statement.
 */
function item(title: string, body: string) {
  return sql`INSERT INTO feed_items (feed_id, upstream_id, upstream_version, author_id, trust, title, body)
    VALUES (${f}, 'card-2', 'v1', 'author-1', 'team', ${title}, ${body})`;
}

const refusals = [
  ['feeds_poll_check', 'error_database_check_violation', sql`UPDATE feeds SET poll_seconds = 9`],
  [
    'feeds_poll_check',
    'error_database_check_violation',
    sql`UPDATE feeds SET poll_seconds = 86401`,
  ],
  ['feeds_status_check', 'error_database_check_violation', sql`UPDATE feeds SET status = 'lost'`],
  ['feeds_settings_check', 'error_database_check_violation', sql`UPDATE feeds SET settings = '[]'`],
  [
    'feeds_name_unique',
    'error_database_unique_violation',
    sql`INSERT INTO feeds (project_id, extension, name, settings, poll_seconds) VALUES (${p}, 'other', 'cards', '{}', 60)`,
  ],
  [
    'cursors_position_check',
    'error_database_check_violation',
    sql`UPDATE cursors SET position = ''`,
  ],
  [
    'cursors_position_check',
    'error_database_check_violation',
    sql`UPDATE cursors SET position = repeat('p', 16385)`,
  ],
  ['cursors_version_check', 'error_database_check_violation', sql`UPDATE cursors SET version = 0`],
  [
    'feed_items_upstream_unique',
    'error_database_unique_violation',
    sql`INSERT INTO feed_items (feed_id, upstream_id, upstream_version, author_id, trust, title, body)
      VALUES (${f}, 'card-1', 'v1', 'author-2', 'outside', 'Again', 'Again')`,
  ],
  [
    'feed_items_trust_check',
    'error_database_check_violation',
    sql`UPDATE feed_items SET trust = 'friend'`,
  ],
  [
    'feed_items_state_check',
    'error_database_check_violation',
    sql`UPDATE feed_items SET state = 'reopened'`,
  ],
  ['feed_items_title_check', 'error_database_check_violation', item('t'.repeat(4097), 'b')],
  ['feed_items_body_check', 'error_database_check_violation', item('t', 'b'.repeat(65537))],
  [
    'feed_items_author_check',
    'error_database_check_violation',
    sql`UPDATE feed_items SET author_id = ''`,
  ],
] as const;

describe('the feed tables', () => {
  test.each(refusals)('refuse a bad row by %s (%s)', async (constraint, code, statement) => {
    expect(await runStatement(database, statement)).toMatchObject({
      ok: false,
      error: { code, constraint },
    });
  });

  test('take a title and body at their byte limits, and a new version of a stored item', async () => {
    expect({
      limits: (await runStatement(database, item('é'.repeat(2048), 'b'.repeat(65536)))).ok,
      version: (
        await runStatement(
          database,
          sql`INSERT INTO feed_items (feed_id, upstream_id, upstream_version, author_id, trust, title, body)
            VALUES (${f}, 'card-1', 'v2', 'author-1', 'team', 'A card', 'Edited')`,
        )
      ).ok,
    }).toEqual({ limits: true, version: true });
  });

  test('keep a position of 16 KiB, enough for a feeder that follows many repositories', async () => {
    const kept = await runStatement(
      database,
      sql`UPDATE cursors SET position = repeat('é', 16384)`,
    );
    expect(kept.ok).toBe(true);
  });

  test('free a feed name once its row is archived', async () => {
    const archived = await runStatement(
      database,
      sql`UPDATE feeds SET archived_at = now() WHERE id = ${f}`,
    );
    const again = await runStatement(
      database,
      sql`INSERT INTO feeds (project_id, extension, name, settings, poll_seconds) VALUES (${p}, 'tracker', 'cards', '{}', 60)`,
    );
    expect({ archived: archived.ok, again: again.ok }).toEqual({ archived: true, again: true });
  });

  test('let the application role write feeds but never delete them', async () => {
    const refused = await runStatement(database, sql`DELETE FROM feed_items`, 'application');
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'error_database_permission_denied' },
    });
  });
});
