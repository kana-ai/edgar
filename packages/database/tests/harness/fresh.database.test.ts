import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase, serverURL } from '../../src/harness';
import { openMigrationDatabase } from '../../src/migrate/run';

const server = openMigrationDatabase(serverURL());

afterAll(async () => {
  await server.destroy();
});

/**
 * Tells which of the given roles exist on the server.
 * @param names The role names.
 * @returns The names that exist.
 */
async function rolesOf(names: readonly string[]): Promise<readonly string[]> {
  const found = await sql<{ name: string }>`
    SELECT rolname AS name FROM pg_roles WHERE rolname = ANY(${names}::text[])`.execute(server);
  return found.rows.map((row) => row.name);
}

describe('freshDatabase', () => {
  test('signs its pool in as a login of the application role, and its owner URL as the owner', async () => {
    const fresh = await freshDatabase();
    const login = new URL(fresh.applicationURL).username;
    const session = await sql<{ login: string; member: boolean }>`
      SELECT session_user AS login, pg_has_role('edgar_application', 'USAGE') AS member`.execute(
      fresh.database,
    );
    await fresh.drop();
    expect({ session: session.rows, owner: new URL(fresh.url).username }).toEqual({
      session: [{ login, member: true }],
      owner: new URL(serverURL()).username,
    });
  });

  test('drops the login of a test database that is gone', async () => {
    const orphan = `edgar_test_orphan_${crypto.randomUUID().replaceAll('-', '')}`;
    await sql`CREATE ROLE ${sql.id(orphan)} LOGIN IN ROLE edgar_application`.execute(server);
    const fresh = await freshDatabase();
    await fresh.drop();
    expect(await rolesOf([orphan])).toEqual([]);
  });

  test('drops its login even when dropping the database fails', async () => {
    const fresh = await freshDatabase();
    const name = new URL(fresh.applicationURL).username;
    await sql`DROP DATABASE ${sql.id(name)} WITH (FORCE)`.execute(server);
    const dropped = await fresh.drop().then(
      () => 'dropped',
      () => 'failed',
    );
    expect({ dropped, roles: await rolesOf([name]) }).toEqual({ dropped: 'failed', roles: [] });
  });
});
