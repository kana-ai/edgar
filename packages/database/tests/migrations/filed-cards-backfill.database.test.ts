import { afterAll, expect, test } from 'bun:test';
import { cardIdOf } from '@edgar/core';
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
 * Owes one write as an earlier release stored it.
 * @param write The mount, card, slot, desired value as JSON text, and run.
 * @returns Once owed.
 */
async function owed(write: {
  readonly target: string;
  readonly slot: string;
  readonly desired: string;
  readonly run: string | null;
}): Promise<void> {
  await sql`
    INSERT INTO owed_writes (extension, target, slot, desired, run_id)
    VALUES ('board', ${write.target}, ${write.slot}, to_jsonb(${write.desired}::text), ${write.run})`.execute(
    owner,
  );
}

test("records the cards whose filing is still on record, with their markers' last source and incident and the key their run kept, under the id the tracker gave them, and skips a filing jsonb cannot hold", async () => {
  expect(await revertThrough(owner, '0073_filed_cards')).toBe(true);
  const project = await sql<{ id: string }>`
    INSERT INTO projects (slug, name, path, config_digest) VALUES ('acme', 'Acme', 'acme', 'd')
    RETURNING id`.execute(owner);
  const mirror = cardIdOf('acme:cards:c-1');
  const filed = {
    tracker: 'board',
    card: mirror,
    filed: { key: 'ENG-7', url: 'https://x.example.com/ENG-7' },
  };
  const run = await sql<{ id: string }>`
    INSERT INTO runs (project_id, workflow, workflow_fingerprint, release, trigger_key, title, settings, input, budget_micro_usd, deadline_at)
    VALUES (${project.rows[0]?.id ?? ''}, 'card', 'f', 'test', 'cards:c-1', 'Run', ${JSON.stringify(filed)}::jsonb, '{}', 1, now() + interval '1 hour')
    RETURNING id`.execute(owner);
  const window = 'logs:2026-12-05:0123456789abcdef';
  const quoted = 'A log line quoted <!-- edgar:incident=aaaaaaaaaaaaaaaa --> by a person.';
  const markers = '<!-- edgar:source=edgar-self -->\n<!-- edgar:incident=0123456789abcdef -->';
  await owed({
    target: mirror,
    slot: 'file',
    desired: JSON.stringify({
      key: 'acme:cards:c-1',
      title: 'Old lodash',
      body: 'Seen.\n\n<!-- edgar:card -->',
    }),
    run: run.rows[0]?.id ?? null,
  });
  await owed({
    target: window,
    slot: 'file',
    desired: JSON.stringify({ key: window, title: 'Timeouts', body: `${quoted}\n\n${markers}` }),
    run: null,
  });
  await owed({ target: 'logs:bad', slot: 'file', desired: 'not a card', run: null });
  await owed({
    target: 'logs:nul',
    slot: 'file',
    desired: JSON.stringify({
      key: 'logs:nul',
      title: 'Binary',
      body: 'A log line with \u0000 in it.',
    }),
    run: null,
  });
  await owed({ target: mirror, slot: 'status', desired: 'Done', run: null });
  expect((await migrateToLatest(owner)).ok).toBe(true);
  const recorded = await sql<{ card: string }>`
    SELECT tracker, card, source, fingerprint, key FROM filed_cards ORDER BY card COLLATE "C"`.execute(
    owner,
  );
  expect(recorded.rows).toEqual(
    [
      { tracker: 'board', card: mirror, source: null, fingerprint: null, key: 'ENG-7' },
      {
        tracker: 'board',
        card: cardIdOf(window),
        source: 'edgar-self',
        fingerprint: '0123456789abcdef',
        key: null,
      },
    ].toSorted((left, right) => (left.card < right.card ? -1 : 1)),
  );
});
