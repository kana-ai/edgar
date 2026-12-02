import { secret } from '@edgar/core';
import { afterAll, describe, expect, test } from 'bun:test';
import { sql } from 'kysely';
import { freshDatabase } from '../../src/harness';
import { provisionApplicationLogin } from '../../src/migrate/login';
import { openMigrationDatabase } from '../../src/migrate/run';
import { DatabaseURL } from '../../src/postgres/url';

const fresh = await freshDatabase();
const owner = openMigrationDatabase(fresh.url);
const target = new URL(fresh.url);
target.username = 'edgar_application';
target.password = 'edgar_application';
const applicationUrl = target.toString();
const application = openMigrationDatabase(DatabaseURL.parse(applicationUrl));

afterAll(async () => {
  await application.destroy();
  await owner.destroy();
  await fresh.drop();
});

/**
 * Reads whether edgar_application may log in, on the given connection.
 * @param connection The connection.
 * @returns Its rolcanlogin.
 */
async function canLogIn(connection: typeof owner): Promise<boolean | undefined> {
  const found = await sql<{ login: boolean }>`
    SELECT rolcanlogin AS login FROM pg_roles WHERE rolname = 'edgar_application'`.execute(
    connection,
  );
  return found.rows[0]?.login;
}

describe('provisionApplicationLogin', () => {
  test('turns a role without login into one that logs in, inside a transaction it rolls back', async () => {
    const seen = await owner.connection().execute(async (connection) => {
      await sql`BEGIN`.execute(connection);
      await sql`ALTER ROLE edgar_application NOLOGIN`.execute(connection);
      const before = await canLogIn(connection);
      const provisioned = await provisionApplicationLogin(connection, secret.parse(applicationUrl));
      const after = await canLogIn(connection);
      await sql`ROLLBACK`.execute(connection);
      return { before, provisioned: provisioned.ok, after };
    });
    expect(seen).toEqual({ before: false, provisioned: true, after: true });
  });

  test('provisions twice, then the application URL signs in as edgar_application', async () => {
    const url = secret.parse(applicationUrl);
    expect([
      await provisionApplicationLogin(owner, url),
      await provisionApplicationLogin(owner, url),
    ]).toEqual([
      { ok: true, value: undefined },
      { ok: true, value: undefined },
    ]);
    const signedIn = await sql<{ name: string }>`SELECT current_user AS name`.execute(application);
    expect(signedIn.rows).toEqual([{ name: 'edgar_application' }]);
  });

  test('every worker that starts at the same time provisions the login', async () => {
    const workers = Array.from({ length: 8 }, () => openMigrationDatabase(fresh.url));
    const url = secret.parse(applicationUrl);
    const rounds = [];
    for (let round = 0; round < 5; round += 1) {
      const started = workers.map(async (worker) => provisionApplicationLogin(worker, url));
      rounds.push(...(await Promise.all(started)));
    }
    await Promise.all(workers.map(async (worker) => worker.destroy()));
    expect(rounds.filter((provisioned) => !provisioned.ok)).toEqual([]);
  });

  test('refuses a connection that signs in as edgar_application', async () => {
    await provisionApplicationLogin(owner, secret.parse(applicationUrl));
    expect(
      await provisionApplicationLogin(application, secret.parse(applicationUrl)),
    ).toMatchObject({
      ok: false,
      error: { code: 'error_database_application_is_owner' },
    });
  });
});
