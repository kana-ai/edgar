import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator, type MigrationResultSet } from 'kysely/migration';
import pg from 'pg';
import { errors } from '../error';
import type { DatabaseURL } from '../postgres/url';
import { migrations } from './list';

/** The session limits of the migration connection: a migration gives up on a held table lock fast, a long rewrite may finish; the migrator lifts lock_timeout while it waits for its advisory lock, so a second migrator waits for the first up to the statement timeout. */
export const migrationOptions = '-c lock_timeout=5000 -c statement_timeout=600000 -c TimeZone=UTC';

/** A migration run that failed and rolled back. */
export interface MigrationFailure extends Problem {
  readonly cause: unknown;
}

/**
 * Opens the one connection migrations run on, as the schema owner.
 * @param url The owner's database URL.
 * @returns The untyped database; destroy it when done.
 */
export function openMigrationDatabase(url: DatabaseURL): Kysely<unknown> {
  const pool = new pg.Pool({ connectionString: url, max: 1, options: migrationOptions });
  return new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });
}

/**
 * Builds the migrator; it takes a session advisory lock, then runs every pending migration in one transaction.
 * @param database The migration connection.
 * @returns The migrator over the package's migrations.
 */
function migratorOf(database: Kysely<unknown>): Migrator {
  return new Migrator({ db: database, provider: { getMigrations: async () => migrations } });
}

/**
 * Turns the migrator's result set into a result.
 * @param set What the migrator returned.
 * @returns The names it applied or reverted, or the failure.
 */
function settle(set: MigrationResultSet): Result<readonly string[], MigrationFailure> {
  const results = set.results ?? [];
  if (set.error === undefined) return ok(results.map((result) => result.migrationName));
  const failed = results.find((result) => result.status === 'Error')?.migrationName ?? 'lock';
  return err({
    ...problem(errors, 'error_database_migration_failed', { migration: failed }),
    cause: set.error,
  });
}

/**
 * Applies every pending migration.
 * @param database The migration connection.
 * @returns The names applied, or the failure.
 */
export async function migrateToLatest(
  database: Kysely<unknown>,
): Promise<Result<readonly string[], MigrationFailure>> {
  return settle(await migratorOf(database).migrateToLatest());
}

/**
 * Reverts the last applied migration.
 * @param database The migration connection.
 * @returns The name reverted, or the failure.
 */
export async function migrateDown(
  database: Kysely<unknown>,
): Promise<Result<readonly string[], MigrationFailure>> {
  return settle(await migratorOf(database).migrateDown());
}

/**
 * Moves the database to one migration: up to it, or down until it is the last applied.
 * @param database The migration connection.
 * @param name The migration to stop at.
 * @returns The names applied or reverted, or the failure.
 */
export async function migrateTo(
  database: Kysely<unknown>,
  name: string,
): Promise<Result<readonly string[], MigrationFailure>> {
  return settle(await migratorOf(database).migrateTo(name));
}
