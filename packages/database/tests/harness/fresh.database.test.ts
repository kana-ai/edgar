import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase, serverURL } from '../../src/harness';
import { openMigrationDatabase } from '../../src/migrate/run';

const server = openMigrationDatabase(serverURL());

/** The advisory lock freshDatabase takes over the template, the orphan sweep and every drop. */
const templateLock = 'edgar_template_';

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

  test('drops its database and login only while no orphan sweep can run, so a sweep never sees its login alone', async () => {
    const fresh = await freshDatabase();
    const name = new URL(fresh.applicationURL).username;
    const seen = await server.connection().execute(async (connection) => {
      await sql`SELECT pg_advisory_lock(hashtext(${templateLock}))`.execute(connection);
      const dropping = fresh.drop();
      try {
        await Bun.sleep(300);
        const database = await sql<{ name: string }>`
          SELECT datname AS name FROM pg_database WHERE datname = ${name}`.execute(connection);
        const roles = await sql<{ name: string }>`
          SELECT rolname AS name FROM pg_roles WHERE rolname = ${name}`.execute(connection);
        return { databases: database.rows.length, roles: roles.rows.map((row) => row.name) };
      } finally {
        await sql`SELECT pg_advisory_unlock(hashtext(${templateLock}))`.execute(connection);
        await dropping;
      }
    });
    expect({ during: seen, after: await rolesOf([name]) }).toEqual({
      during: { databases: 1, roles: [name] },
      after: [],
    });
  });
});
