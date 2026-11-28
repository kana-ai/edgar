import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { sql, type Kysely } from 'kysely';
import { migrateToLatest, openMigrationDatabase } from '../migrate/run';
import { createDatabase, defaultSessionLimits, type Database } from '../postgres/pool';
import { parseDatabaseURL, type DatabaseURL } from '../postgres/url';

const templatePrefix = 'edgar_template_';

const migrationFolder = new URL('../../migrations/', import.meta.url);

/** A database of its own for one test file, cloned from the migrated template. */
export interface FreshDatabase {
  readonly url: DatabaseURL;
  readonly database: Database;
  readonly drop: () => Promise<void>;
}

/**
 * Reads the server URL the database tests run against; a missing one is a broken test setup.
 * @returns The owner URL of the server.
 */
export function serverURL(): DatabaseURL {
  const parsed = parseDatabaseURL(
    Bun.env['EDGAR_DATABASE_OWNER_URL'] ?? '',
    'EDGAR_DATABASE_OWNER_URL',
  );
  if (!parsed.ok) throw new Error('the database tests need EDGAR_DATABASE_OWNER_URL');
  return parsed.value;
}

/**
 * Points a server URL at another database of the same server.
 * @param url The server URL.
 * @param name The database name.
 * @returns The URL of that database.
 */
export function databaseURL(url: DatabaseURL, name: string): DatabaseURL {
  const target = new URL(url);
  target.pathname = `/${name}`;
  const parsed = parseDatabaseURL(target.toString(), 'database URL');
  if (!parsed.ok) throw new Error(`no database URL for ${name}`);
  return parsed.value;
}

/**
 * Hashes the migration sources, so a changed migration builds a new template.
 * @returns The first 16 hexadecimal digits of the hash.
 */
async function migrationsHash(): Promise<string> {
  const hash = createHash('sha256');
  for (const name of (await readdir(migrationFolder)).toSorted()) {
    hash.update(name);
    hash.update(await readFile(new URL(name, migrationFolder)));
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Builds the template from template0 and the migrations, unless it exists, and drops older templates.
 * @param server A connection to the server holding the template lock.
 * @param url The server URL.
 * @param template The template name.
 * @returns Once the template exists.
 */
async function ensureTemplate(
  server: Kysely<unknown>,
  url: DatabaseURL,
  template: string,
): Promise<void> {
  const found = await sql`SELECT 1 FROM pg_database WHERE datname = ${template}`.execute(server);
  if (found.rows.length > 0) return;
  const building = `${template}_building`;
  await sql`DROP DATABASE IF EXISTS ${sql.id(building)} WITH (FORCE)`.execute(server);
  await sql`CREATE DATABASE ${sql.id(building)} TEMPLATE template0`.execute(server);
  const migration = openMigrationDatabase(databaseURL(url, building));
  const migrated = await migrateToLatest(migration);
  if (!migrated.ok) throw new Error('the migrations failed', { cause: migrated.error.cause });
  await migration.destroy();
  await sql`ALTER DATABASE ${sql.id(building)} RENAME TO ${sql.id(template)}`.execute(server);
  const old = await sql<{ name: string }>`
    SELECT datname AS name FROM pg_database
    WHERE starts_with(datname, ${templatePrefix}) AND datname <> ${template}`.execute(server);
  for (const row of old.rows)
    await sql`DROP DATABASE ${sql.id(row.name)} WITH (FORCE)`.execute(server);
}

/**
 * Creates a database for one test file from the migrated template.
 * @param poolSize How many connections its pool may open.
 * @returns The database, its URL, and a function that closes and drops it.
 */
export async function freshDatabase(poolSize: number = 4): Promise<FreshDatabase> {
  const url = serverURL();
  const template = `${templatePrefix}${await migrationsHash()}`;
  const name = `edgar_test_${process.pid}_${crypto.randomUUID().replaceAll('-', '')}`;
  await using server = openMigrationDatabase(url);
  await server.connection().execute(async (connection) => {
    await sql`SELECT pg_advisory_lock(hashtext(${templatePrefix}))`.execute(connection);
    await ensureTemplate(connection, url, template);
    await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE ${sql.id(template)}`.execute(connection);
    await sql`SELECT pg_advisory_unlock(hashtext(${templatePrefix}))`.execute(connection);
  });
  const target = databaseURL(url, name);
  const database = createDatabase({ ...defaultSessionLimits, url: target, poolSize });
  const drop = async (): Promise<void> => {
    await database.destroy();
    await using owner = openMigrationDatabase(url);
    await sql`DROP DATABASE ${sql.id(name)} WITH (FORCE)`.execute(owner);
  };
  return { url: target, database, drop };
}
