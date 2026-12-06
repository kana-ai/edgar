import type { Workspace } from '@edgar/configuration';
import { fromThrowing, ok } from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { enqueueHealth } from '@edgar/engine';
import { statfsSync } from 'node:fs';
import type { SessionSettings } from '../configuration';
import type { Logger } from './logger';

/** A folder below the floor: where, its free gigabytes and the floor. */
export interface DiskLow {
  readonly path: string;
  readonly freeGb: number;
  readonly floorGb: number;
}

/** Whether a worker has disk enough to start a run, and the warning its health check shows while it has not. */
export interface DiskFloor {
  readonly room: () => boolean;
  readonly warning: () => string | undefined;
}

const gigabyte = 1024 ** 3;

/** How long one look at the disk holds, as the claim loop asks every second. */
const lookMilliseconds = 60_000;

/**
 * Reads the free gigabytes an ordinary user may write under a folder.
 * @param path The folder.
 * @returns The free gigabytes, or undefined where the folder cannot be read.
 */
export function freeGigabytes(path: string): number | undefined {
  const read = fromThrowing(
    () => statfsSync(path),
    () => undefined,
  );
  return read.ok ? (read.value.bavail * read.value.bsize) / gigabyte : undefined;
}

/**
 * Finds the folder with the least free disk, when it is below the floor; a floor of 0 turns the check off.
 * @param paths The folders that fill.
 * @param floorGb The floor in gigabytes.
 * @param free Reads a folder's free gigabytes.
 * @returns The lowest folder below the floor, or undefined.
 */
export function lowestBelow(
  paths: readonly string[],
  floorGb: number,
  free: (path: string) => number | undefined,
): DiskLow | undefined {
  if (floorGb === 0) return undefined;
  const least = paths.reduce<DiskLow | undefined>((found, path) => {
    const freeGb = free(path);
    if (freeGb === undefined || (found !== undefined && found.freeGb <= freeGb)) return found;
    return { path, freeGb, floorGb };
  }, undefined);
  return least !== undefined && least.freeGb < floorGb ? least : undefined;
}

/**
 * Says that a folder is below the floor.
 * @param low The folder.
 * @returns The sentence.
 */
export function lowText(low: DiskLow): string {
  return `${low.path} has ${low.freeGb.toFixed(1)} GB free, below the floor of ${low.floorGb} GB, so this worker starts no new run until there is more`;
}

/**
 * Watches the disk of the folders a worker fills, looking at most once a minute, and calls `onLow` once each time it goes below the floor.
 * @param settings The folders, the floor, the free space reader, the clock and what to do when it goes low.
 * @returns The floor the claim loop and the health check ask.
 */
export function diskFloor(settings: {
  readonly paths: readonly string[];
  readonly floorGb: number;
  readonly free?: (path: string) => number | undefined;
  readonly now?: () => number;
  readonly onLow: (low: DiskLow) => void;
}): DiskFloor {
  const seen: { at: number; low: DiskLow | undefined } = { at: -Infinity, low: undefined };
  const look = (): DiskLow | undefined => {
    const now = settings.now?.() ?? Date.now();
    if (now - seen.at < lookMilliseconds) return seen.low;
    const was = seen.low;
    seen.at = now;
    seen.low = lowestBelow(settings.paths, settings.floorGb, settings.free ?? freeGigabytes);
    if (seen.low !== undefined && was === undefined) settings.onLow(seen.low);
    return seen.low;
  };
  return {
    room: () => look() === undefined,
    warning: () => {
      const low = look();
      return low === undefined ? undefined : lowText(low);
    },
  };
}

/**
 * Lists the folders a worker fills: the workspace, and the slots, runs and caches of its sessions.
 * @param root The workspace root.
 * @param sessions The session settings, when the worker runs sessions.
 * @returns The folders, each once.
 */
export function diskPaths(root: string, sessions: SessionSettings | undefined): readonly string[] {
  const cache = sessions?.toolchains?.cacheRoot;
  const paths = [root, sessions?.slotsRoot, sessions?.runsRoot, cache];
  return [...new Set(paths.filter((path) => path !== undefined))];
}

/**
 * Queues one health notice for the admins that a folder is low on disk, once per folder and UTC day however many low spells or workers see it, and logs each spell; a failure to queue it is only logged.
 * @param database The worker's database.
 * @param release The release, which the notice names.
 * @param low The folder below the floor.
 * @param logger Where it is logged.
 * @returns Once queued or logged.
 */
export async function reportLow(
  database: Database,
  release: string,
  low: DiskLow,
  logger: Logger,
): Promise<void> {
  logger.log('warn', 'disk low', { path: low.path, freeGb: low.freeGb, floorGb: low.floorGb });
  const summary = `A worker of EDGAR ${release}: ${lowText(low)}. Runs already going finish.`;
  const dedupeKey = `health:disk:${low.path}:${new Date().toISOString().slice(0, 10)}`;
  const queued = await transaction(database, async (open) =>
    ok(
      await enqueueHealth(open, {
        runId: null,
        dedupeKey,
        event: 'admin_problem',
        state: 'unhealthy',
        summary,
      }),
    ),
  );
  if (!queued.ok) logger.log('warn', 'health notice not queued', { code: queued.error.code });
}

/**
 * Builds the disk floor of one worker from its workspace's `[limits] min_free_disk_gb`, over the workspace and its session folders, queueing a health notice each time it goes low.
 * @param input The workspace, the database and the release.
 * @param context The logger, where a bug goes, and the session settings.
 * @returns The floor.
 */
export function workerFloor(
  input: { readonly workspace: Workspace; readonly database: Database; readonly release: string },
  context: {
    readonly logger: Logger;
    readonly fatal: (thrown: unknown) => void;
    readonly sessions?: SessionSettings | undefined;
  },
): DiskFloor {
  const { workspace, database, release } = input;
  return diskFloor({
    paths: diskPaths(workspace.root, context.sessions),
    floorGb: workspace.file.limits.min_free_disk_gb,
    onLow: (low) => {
      reportLow(database, release, low, context.logger).then(undefined, context.fatal);
    },
  });
}
