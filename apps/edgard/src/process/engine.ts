import type { Workspace } from '@edgar/configuration';
import {
  err,
  ok,
  Secret,
  type Environment,
  type Problem,
  type Problems,
  type Result,
} from '@edgar/core';
import {
  createDatabase,
  defaultSessionLimits,
  migrateToLatest,
  openMigrationDatabase,
  provisionApplicationLogin,
  type DatabaseURL,
} from '@edgar/database';
import { databaseURLs, workerPoolSize } from '@edgar/doctor';
import type { Logger } from './logger';
import type { DaemonEngine, EngineContext } from './context';
import { launch } from './launch';

/**
 * An engine that never started, because the workspace or its database URL is missing; the database check says why.
 * @param detail Why it did not start.
 * @returns The engine whose check fails.
 */
function notStarted(detail: string): DaemonEngine {
  return {
    check: () => ({ name: 'engine', status: 'fail', detail }),
    stop: () => Promise.resolve(),
  };
}

/**
 * Migrates the database to the latest schema as its owner, then gives edgar_application its login from the application URL; racing workers wait on the migrator's advisory lock.
 * @param urls The owner's and the application's database URLs.
 * @param logger Where the migration is logged.
 * @returns Nothing, or the migration or login failure.
 */
async function migrate(
  urls: { readonly owner: DatabaseURL; readonly application: DatabaseURL },
  logger: Logger,
): Promise<Result<void, Problem>> {
  const migration = openMigrationDatabase(urls.owner);
  const migrated = await migrateToLatest(migration);
  const login = migrated.ok
    ? await provisionApplicationLogin(migration, new Secret(urls.application))
    : ok(undefined);
  await migration.destroy();
  if (!migrated.ok) return err(migrated.error);
  if (!login.ok) return login;
  logger.log('info', 'migrated', { applied: migrated.value });
  return ok(undefined);
}

/**
 * Migrates the workspace's database, syncs its agents and feeds, registers this process as a worker and starts the engine and the feed poll loop.
 * @param workspace The loaded workspace, or undefined when it did not load.
 * @param environment The workspace's variables.
 * @param release The release this process runs.
 * @param context Where the engine logs, where a bug goes, and the mount loader.
 * @returns The engine, or the failures the supervisor restarts on.
 */
export async function startDaemonEngine(
  workspace: Workspace | undefined,
  environment: Environment,
  release: string,
  context: EngineContext,
): Promise<Result<DaemonEngine, Problems>> {
  if (workspace === undefined) return ok(notStarted('the workspace did not load'));
  const urls = databaseURLs(workspace, environment);
  if (!urls.ok) return ok(notStarted(urls.error.map((found) => found.code).join(', ')));
  const migrated = await migrate(urls.value, context.logger);
  if (!migrated.ok) return err([migrated.error]);
  const poolSize = workerPoolSize(workspace.file.workers.slots);
  const url = urls.value.application;
  const database = createDatabase({ ...defaultSessionLimits, url, poolSize });
  const started = await launch({ workspace, environment, database, url, release }, context);
  if (!started.ok) {
    await database.destroy();
    return started;
  }
  return ok({
    check: started.value.check,
    stop: async () => {
      await started.value.stop();
      await database.destroy();
    },
  });
}
