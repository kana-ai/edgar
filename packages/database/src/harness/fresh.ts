import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { sql, type Kysely } from 'kysely';
import { migrateToLatest, openMigrationDatabase } from '../migrate/run';
import { createDatabase, defaultSessionLimits, type Database } from '../postgres/pool';
import { parseDatabaseURL, type DatabaseURL } from '../postgres/url';

const templatePrefix = 'edgar_template_';

const migrationFolder = new URL('../../migrations/', import.meta.url);

/** The owner's pool of each fresh database, for setup only the owner may run. */
const owners = new WeakMap<Database, Database>();

/** A database of its own for one test file, cloned from the migrated template: `url` signs in as the owner, `applicationURL` as the test's own login of the application role. */
export interface FreshDatabase {
  readonly url: DatabaseURL;
  readonly applicationURL: DatabaseURL;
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
 * Finds the owner's pool of a fresh database; a database from anywhere else is a broken test setup.
 * @param database The fresh database, signed in as its application login.
 * @returns The same database signed in as the owner.
 */
export function ownerPoolOf(database: Database): Database {
  const owner = owners.get(database);
  if (owner === undefined) throw new Error('only a database from freshDatabase has an owner');
  return owner;
}

/**
 * Drops the logins of test databases that are gone, as when a test process died before its drop.
 * @param server A connection to the server holding the template lock.
 * @returns Once they are dropped.
 */
async function dropOrphanLogins(server: Kysely<unknown>): Promise<void> {
  const orphans = await sql<{ name: string }>`
    SELECT rolname AS name FROM pg_roles r
    WHERE starts_with(rolname, 'edgar_test_')
      AND NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datname = r.rolname)`.execute(server);
  for (const row of orphans.rows)
    await sql`DROP ROLE IF EXISTS ${sql.id(row.name)}`.execute(server);
}

/**
 * Drops a test database and its login while holding the template lock, so another process sweeping orphan logins never sees the login between the two drops and drops it at the same moment.
 * @param connection One connection to the server as the owner.
 * @param name The database's name, its login's too.
 * @returns Once both are dropped and the lock is released.
 */
async function dropUnderLock(connection: Kysely<unknown>, name: string): Promise<void> {
  await sql`SELECT pg_advisory_lock(hashtext(${templatePrefix}))`.execute(connection);
  try {
    await sql`DROP DATABASE ${sql.id(name)} WITH (FORCE)`.execute(connection);
  } finally {
    try {
      await sql`DROP ROLE IF EXISTS ${sql.id(name)}`.execute(connection);
    } finally {
      await sql`SELECT pg_advisory_unlock(hashtext(${templatePrefix}))`.execute(connection);
    }
  }
}

/**
 * Creates the login of one test database, a member of edgar_application as the server's own login is, so each query of the test has the application role's rights and sees the sessions of that login, never the owner's.
 * @param server A connection to the server as the owner.
 * @param target The URL of the test database as the owner.
 * @param name The login's name, the database's own.
 * @returns The URL of the test database as that login; when the login cannot be created, the database is dropped and the failure throws.
 */
async function applicationLogin(
  server: Kysely<unknown>,
  target: DatabaseURL,
  name: string,
): Promise<DatabaseURL> {
  const password = crypto.randomUUID().replaceAll('-', '');
  try {
    await sql`CREATE ROLE ${sql.id(name)} LOGIN PASSWORD ${sql.lit(password)} IN ROLE edgar_application`.execute(
      server,
    );
  } catch (thrown) {
    await sql`DROP DATABASE ${sql.id(name)} WITH (FORCE)`.execute(server);
    throw new Error(`no login for the test database ${name}`, { cause: thrown });
  }
  const login = new URL(target);
  login.username = name;
  login.password = password;
  const parsed = parseDatabaseURL(login.toString(), 'application login URL');
  if (!parsed.ok) throw new Error(`no application login URL for ${name}`);
  return parsed.value;
}

/**
 * Creates a database for one test file from the migrated template, whose pool signs in as a login of the application role, as the server does, and whose owner's pool `ownerPoolOf` gives.
 * @param poolSize How many connections its pool may open.
 * @returns The database, its owner and login URLs, and a function that closes it and drops it with its login, the login even when the rest fails.
 */
export async function freshDatabase(poolSize: number = 4): Promise<FreshDatabase> {
  const url = serverURL();
  const template = `${templatePrefix}${await migrationsHash()}`;
  const name = `edgar_test_${process.pid}_${crypto.randomUUID().replaceAll('-', '')}`;
  await using server = openMigrationDatabase(url);
  await server.connection().execute(async (connection) => {
    await sql`SELECT pg_advisory_lock(hashtext(${templatePrefix}))`.execute(connection);
    await ensureTemplate(connection, url, template);
    await dropOrphanLogins(connection);
    await sql`CREATE DATABASE ${sql.id(name)} TEMPLATE ${sql.id(template)}`.execute(connection);
    await sql`SELECT pg_advisory_unlock(hashtext(${templatePrefix}))`.execute(connection);
  });
  const target = databaseURL(url, name);
  const login = await applicationLogin(server, target, name);
  const database = createDatabase({ ...defaultSessionLimits, url: login, poolSize });
  const owner = createDatabase({ ...defaultSessionLimits, url: target, poolSize: 2 });
  owners.set(database, owner);
  const drop = async (): Promise<void> => {
    await using cleanup = openMigrationDatabase(url);
    try {
      await Promise.all([database.destroy(), owner.destroy()]);
    } finally {
      await cleanup.connection().execute(async (connection) => dropUnderLock(connection, name));
    }
  };
  return { url: target, applicationURL: login, database, drop };
}
