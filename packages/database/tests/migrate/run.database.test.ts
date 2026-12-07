import { afterAll, describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import { sql } from 'kysely';
import { databaseURL, serverURL } from '../../src/harness';
import { migrations } from '../../src/migrate/list';
import { migrateDown, migrateToLatest, openMigrationDatabase } from '../../src/migrate/run';

const server = openMigrationDatabase(serverURL());
const names: string[] = [];

/**
 * Creates an empty database from template0 and opens a migration connection to it.
 * @returns The migration connection.
 */
async function emptyDatabase(): Promise<ReturnType<typeof openMigrationDatabase>> {
  const name = `edgar_migrations_${process.pid}_${names.length}`;
  names.push(name);
  await sql`DROP DATABASE IF EXISTS ${sql.id(name)} WITH (FORCE)`.execute(server);
  await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE template0`.execute(server);
  return openMigrationDatabase(databaseURL(serverURL(), name));
}

/**
 * Lists the tables of the public schema.
 * @param database The connection.
 * @returns Their names, sorted, without the migration bookkeeping.
 */
async function tables(
  database: ReturnType<typeof openMigrationDatabase>,
): Promise<readonly string[]> {
  const result = await sql<{ name: string }>`
    SELECT tablename AS name FROM pg_tables
    WHERE schemaname = 'public' AND NOT starts_with(tablename, 'kysely_')
    ORDER BY tablename`.execute(database);
  return result.rows.map((row) => row.name);
}

afterAll(async () => {
  for (const name of names)
    await sql`DROP DATABASE IF EXISTS ${sql.id(name)} WITH (FORCE)`.execute(server);
  await server.destroy();
});

const all = Object.keys(migrations);

describe('the migrations', () => {
  test('go up on an empty database, down to nothing, and up again from a new session, as pg_search caches its index method per session', async () => {
    const database = await emptyDatabase();
    const up = await migrateToLatest(database);
    const built = await tables(database);
    const downs = [];
    for (let step = 0; step < all.length; step += 1) downs.push(await migrateDown(database));
    const emptied = await tables(database);
    await database.destroy();
    const reopened = openMigrationDatabase(databaseURL(serverURL(), names.at(-1) ?? ''));
    const again = await migrateToLatest(reopened);
    await reopened.destroy();
    expect({
      up,
      built: built.length,
      downs: downs.map((down) => down.ok),
      emptied,
      again,
    }).toEqual({
      up: { ok: true, value: all },
      built: 49,
      downs: all.map(() => true),
      emptied: [],
      again: { ok: true, value: all },
    });
  });

  test('apply once when two migrators race: one applies, the other finds nothing pending', async () => {
    const first = await emptyDatabase();
    const second = openMigrationDatabase(databaseURL(serverURL(), names.at(-1) ?? ''));
    const results = await Promise.all([migrateToLatest(first), migrateToLatest(second)]);
    await Promise.all([first.destroy(), second.destroy()]);
    expect(results).toContainEqual(ok(all));
    expect(results).toContainEqual(ok([]));
  });

  test('wait for a migrator that holds the lock longer than the session lock_timeout, then find nothing pending', async () => {
    const holder = await emptyDatabase();
    await migrateToLatest(holder);
    await sql`SELECT pg_advisory_lock(3853314791062309107)`.execute(holder);
    const waiter = openMigrationDatabase(databaseURL(serverURL(), names.at(-1) ?? ''));
    const started = Date.now();
    const waiting = migrateToLatest(waiter);
    await Bun.sleep(6_000);
    await sql`SELECT pg_advisory_unlock(3853314791062309107)`.execute(holder);
    const waited = await waiting;
    await Promise.all([holder.destroy(), waiter.destroy()]);
    expect(waited).toEqual(ok([]));
    expect(Date.now() - started).toBeGreaterThan(5_500);
  });

  test('give the application role no DELETE except on leases, stack leases, pause allowances, OAuth codes, watch sweeps and project grants, and no UPDATE on the append-only tables', async () => {
    const database = await emptyDatabase();
    const migrated = await migrateToLatest(database);
    const rights = await sql<{ name: string; deletes: boolean; updates: boolean }>`
      SELECT tablename AS name,
        has_table_privilege('edgar_application', tablename::regclass, 'DELETE') AS deletes,
        has_table_privilege('edgar_application', tablename::regclass, 'UPDATE') AS updates
      FROM pg_tables WHERE schemaname = 'public' AND NOT starts_with(tablename, 'kysely_')
      ORDER BY tablename`.execute(database);
    const filed = await sql<{ column: string }>`
      SELECT attname AS column FROM pg_attribute
      WHERE attrelid = 'filed_cards'::regclass AND attnum > 0 AND NOT attisdropped
        AND has_column_privilege('edgar_application', 'filed_cards', attname, 'UPDATE')
      ORDER BY attname`.execute(database);
    await database.destroy();
    expect(filed.rows.map((row) => row.column)).toEqual([
      'baseline_body',
      'baseline_title',
      'body',
      'key',
      'title',
      'upstream_version',
    ]);
    expect({
      migrated: migrated.ok,
      deletes: rights.rows.filter((row) => row.deletes).map((row) => row.name),
      frozen: rights.rows.filter((row) => !row.updates).map((row) => row.name),
    }).toEqual({
      migrated: true,
      deletes: [
        'leases',
        'member_grants',
        'oauth_codes',
        'pause_allowances',
        'stack_leases',
        'watch_sweeps',
      ],
      frozen: [
        'access_tokens',
        'card_requests',
        'chat_messages',
        'chat_threads',
        'claim_holds',
        'credential_usage',
        'credentials',
        'filed_cards',
        'oauth_clients',
        'oauth_codes',
        'own_comments',
        'pauses',
        'prices',
        'questions',
        'session_events',
        'settings_changes',
        'stack_leases',
        'step_events',
        'usage',
      ],
    });
  });
});
