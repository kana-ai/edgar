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
 * Stores a member and sets their review level.
 * @param database The migration connection.
 * @param name The member's name.
 * @param level The level to store, or null for none.
 * @returns Whether the database took it.
 */
async function storedLevel(
  database: Kysely<unknown>,
  name: string,
  level: string | null,
): Promise<'stored' | 'refused'> {
  return sql`
    INSERT INTO members (identity, email, display_name, review_level)
    VALUES (${`${name}-subject`}, ${`${name}@example.com`}, ${name}, ${level})`
    .execute(database)
    .then(
      () => 'stored',
      () => 'refused',
    );
}

describe('0056_member_review_level', () => {
  test('takes no level or one of the four, refuses any other, and drops the column on the way down', async () => {
    const levels = [null, 'just_fix_it', 'ask_blockers', 'ask_everything', 'review_only', 'yolo'];
    const said = await Promise.all(
      levels.map((level, index) => storedLevel(owner, `member-${index}`, level)),
    );
    expect(said).toEqual(['stored', 'stored', 'stored', 'stored', 'stored', 'refused']);
    expect(await revertThrough(owner, '0056_member_review_level')).toBe(true);
    const column = await sql<{ name: string }>`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_name = 'members' AND column_name = 'review_level'`.execute(owner);
    expect(column.rows).toEqual([]);
    expect((await migrateToLatest(owner)).ok).toBe(true);
  });
});
