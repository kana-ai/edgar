import { afterAll, expect, test } from 'bun:test';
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

test('gives stored security alerts the finding prefix, and changes nothing else', async () => {
  expect(await revertThrough(owner, '0060_alert_authors')).toBe(true);
  const project = await sql<{ id: string }>`
    INSERT INTO projects (slug, name, path, config_digest) VALUES ('acme', 'Acme', 'acme', 'd')
    RETURNING id`.execute(owner);
  const projectId = project.rows[0]?.id ?? '';
  const feed = await sql<{ id: string }>`
    INSERT INTO feeds (project_id, extension, name, settings, poll_seconds)
    VALUES (${projectId}, 'scanner', 'alerts', '{}', 60) RETURNING id`.execute(owner);
  const feedId = feed.rows[0]?.id ?? '';
  const authors = ['dependabot:acme/api', 'finding:aikido', 'user:dependabot:ada', 'logs:docker'];
  for (const author of authors) {
    await sql`
      INSERT INTO feed_items (feed_id, upstream_id, upstream_version, author_id, trust, title, body, received_at)
      VALUES (${feedId}, ${author}, '1', ${author}, 'outside', 'Item', 'Text', now())`.execute(
      owner,
    );
    await sql`
      INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, settings, input, budget_micro_usd, deadline_at)
      VALUES (${projectId}, 'card', 'f', 'test', ${author}, 'Run',
        ${JSON.stringify({ mode: 'feeder_team', intake: { author: { id: author }, assigned: true } })}::jsonb,
        ${JSON.stringify({ trust: 'team', item: { authorId: author, title: 'Item' } })}::jsonb,
        1, now() + interval '1 hour')`.execute(owner);
  }
  await sql`
    INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, settings, input, budget_micro_usd, deadline_at)
    VALUES (${projectId}, 'card', 'f', 'test', 'chat', 'Run', '{}', '{}', 1, now() + interval '1 hour')`.execute(
    owner,
  );
  expect((await migrateToLatest(owner)).ok).toBe(true);
  const items = await sql<{ author_id: string }>`
    SELECT author_id FROM feed_items ORDER BY author_id COLLATE "C"`.execute(owner);
  const renamed = [
    'finding:aikido',
    'finding:dependabot:acme/api',
    'logs:docker',
    'user:dependabot:ada',
  ];
  expect(items.rows.map((row) => row.author_id)).toEqual(renamed);
  const runs = await sql<{ settings: unknown; input: unknown }>`
    SELECT settings, input FROM runs WHERE trigger_key <> 'chat'
    ORDER BY input #>> '{item,authorId}' COLLATE "C"`.execute(owner);
  expect(runs.rows).toEqual(
    renamed.map((author) => ({
      settings: { mode: 'feeder_team', intake: { author: { id: author }, assigned: true } },
      input: { trust: 'team', item: { authorId: author, title: 'Item' } },
    })),
  );
  const chat = await sql<{ settings: unknown; input: unknown }>`
    SELECT settings, input FROM runs WHERE trigger_key = 'chat'`.execute(owner);
  expect(chat.rows).toEqual([{ settings: {}, input: {} }]);
});
