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
 * Reads the card the pause's own columns allow.
 * @param database The migration connection.
 * @param pause The pause.
 * @returns Its project and ticket, both null when it names none.
 */
async function columnsOf(
  database: Kysely<unknown>,
  pause: string,
): Promise<{ project: string | null; ticket: string | null } | undefined> {
  const rows = await sql<{ project: string | null; ticket: string | null }>`
    SELECT allowed_project_id AS project, allowed_ticket AS ticket FROM pauses WHERE id = ${pause}`.execute(
    database,
  );
  return rows.rows[0];
}

describe('0068_pause_allowances', () => {
  test('copies the card an open pause allows into the list, leaves the old columns empty, and puts one card back on the way down', async () => {
    expect(await revertThrough(owner, '0068_pause_allowances')).toBe(true);
    const project = await sql<{ id: string }>`
      INSERT INTO projects (slug, name, path, config_digest) VALUES ('acme-web', 'acme-web', 'acme-web', 'd')
      RETURNING id`.execute(owner);
    const projectId = project.rows[0]?.id ?? '';
    const pause = await sql<{ id: string }>`
      INSERT INTO pauses (reason, allowed_project_id, allowed_ticket) VALUES ('Proving a fix', ${projectId}, 'ACME-1')
      RETURNING id`.execute(owner);
    const pauseId = pause.rows[0]?.id ?? '';
    expect((await migrateToLatest(owner)).ok).toBe(true);
    const listed = await sql<{ project: string; ticket: string }>`
      SELECT project_id AS project, ticket FROM pause_allowances WHERE pause_id = ${pauseId}`.execute(
      owner,
    );
    expect(listed.rows).toEqual([{ project: projectId, ticket: 'ACME-1' }]);
    expect(await columnsOf(owner, pauseId)).toEqual({ project: null, ticket: null });
    expect(await revertThrough(owner, '0068_pause_allowances')).toBe(true);
    expect(await columnsOf(owner, pauseId)).toEqual({ project: projectId, ticket: 'ACME-1' });
    const table = await sql<{ name: string }>`
      SELECT table_name AS name FROM information_schema.tables WHERE table_name = 'pause_allowances'`.execute(
      owner,
    );
    expect(table.rows).toEqual([]);
    expect((await migrateToLatest(owner)).ok).toBe(true);
  });
});
