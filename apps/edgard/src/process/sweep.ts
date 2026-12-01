import {
  describeThrown,
  err,
  fromPromise,
  ok,
  problem,
  runId,
  type Problem,
  type Problems,
  type Result,
  type RunId,
} from '@edgar/core';
import { transaction, type Database } from '@edgar/database';
import { deploySignal, type RunStatus } from '@edgar/engine';
import type { Slots } from '@edgar/runtime';
import { sql } from 'kysely';
import { opendir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { errors } from '../error';
import type { Logger } from './logger';

/** How long a slot folder with no run row must sit untouched before the sweep removes it, in milliseconds. */
const orphanAge = 86_400_000;

/** When the first sweep runs after start, and how often it runs after that, in milliseconds. */
const sweepIntervals = { start: 60_000, every: 3_600_000 } as const;

/** How many slot folders one pass reads at most, and how many it removes at most, so a pass stays short. */
export const sweepBounds = { listed: 1000, removals: 50 } as const;

/** What one sweep pass needs: the slots folder, the service that removes a slot, the reader of `[retention] slot_days`, and the bounds. */
export interface SweepOptions {
  readonly folder: string;
  readonly slots: Pick<Slots, 'remove'>;
  readonly slotDays: () => Promise<Result<number, Problems>>;
  readonly limits: { readonly listed: number; readonly removals: number };
}

/** What one pass did: slots removed, folders kept, and removes that failed and wait for the next pass. */
export interface SweepTally {
  readonly removed: number;
  readonly kept: number;
  readonly failed: number;
}

/** A run row as the sweep reads it: its status, the signal it waits on, and whether it finished longer ago than slot_days. */
interface RunState {
  readonly status: RunStatus;
  readonly wait_signal: string | null;
  readonly expired: boolean;
}

/**
 * Tells a missing folder from one that cannot be read.
 * @param thrown What reading the folder threw.
 * @returns True when the folder does not exist.
 */
function missing(thrown: unknown): boolean {
  return thrown instanceof Error && 'code' in thrown && thrown.code === 'ENOENT';
}

/**
 * Reads the names of at most `limit` folders in the slots folder; a folder that does not exist yet has none.
 * shortcut: past `limit` folders a pass sees only the first ones the file system lists, so a folder further down waits until removes make room; page by name if hosts keep thousands of live slots.
 * @param folder The slots folder.
 * @param limit The most names read.
 * @returns The names, or `error_slots_unreadable`.
 */
async function listFolders(
  folder: string,
  limit: number,
): Promise<Result<readonly string[], Problem>> {
  const listed = await fromPromise(
    async () => {
      const names: string[] = [];
      for await (const entry of await opendir(folder)) {
        if (entry.isDirectory()) names.push(entry.name);
        if (names.length >= limit) break;
      }
      return names;
    },
    (thrown) => (missing(thrown) ? undefined : describeThrown(thrown)),
  );
  if (listed.ok) return listed;
  return listed.error === undefined
    ? ok([])
    : err(problem(errors, 'error_slots_unreadable', { folder, reason: listed.error }));
}

/** The most retries the sweep follows from the run a slot folder is named by. */
const retryDepth = 20;

/** A run row as the chain query returns it, with the run its folder is named by. */
interface ChainRow extends RunState {
  readonly root: string;
}

/**
 * Reads, for each run named by a slot folder, its status and the statuses of the retries after it, oldest first, since a retry works in the slot of the run it retries; each with its wait signal and whether it finished longer ago than slot_days, in one query.
 * @param database The worker's database.
 * @param ids The run ids the folders are named by.
 * @param slotDays How many days a failed run's slot is kept.
 * @returns The attempts of each run that still has a row, by the id its folder is named by.
 */
async function statesOf(
  database: Database,
  ids: readonly RunId[],
  slotDays: number,
): Promise<Result<ReadonlyMap<string, readonly RunState[]>, Problem>> {
  if (ids.length === 0) return ok(new Map());
  const rows = await transaction(database, async (open) => {
    const found = await sql<ChainRow>`
      WITH RECURSIVE chain (root, id, depth) AS (
        SELECT id, id, 0 FROM runs WHERE id IN (${sql.join(ids)})
        UNION ALL
        SELECT chain.root, runs.id, chain.depth + 1
        FROM chain JOIN runs ON runs.retry_of = chain.id
        WHERE chain.depth < ${retryDepth}
      )
      SELECT chain.root::text AS root, runs.status, runs.wait_signal,
        coalesce(runs.finished_at < now() - make_interval(days => ${slotDays}), false) AS expired
      FROM chain JOIN runs ON runs.id = chain.id
      ORDER BY chain.root, runs.created_at, runs.id`.execute(open);
    return ok(found.rows);
  });
  if (!rows.ok) return rows;
  const attempts = new Map<string, RunState[]>();
  for (const row of rows.value) attempts.set(row.root, [...(attempts.get(row.root) ?? []), row]);
  return ok(attempts);
}

/**
 * Decides from its run whether a slot can go: a succeeded or cancelled run never needs it again, nor does a run that only waits for its merged fix to deploy; a failed run keeps it for slot_days so a retry finds its work, and a run still going or waiting on anything else keeps it.
 * @param state The run's state.
 * @returns True when the slot can be removed.
 */
function finishedWith(state: RunState): boolean {
  switch (state.status) {
    case 'succeeded':
    case 'cancelled':
      return true;
    case 'failed':
      return state.expired;
    case 'waiting':
      return state.wait_signal === deploySignal;
    case 'pending':
    case 'claimed':
    case 'running':
    case 'parked':
      return false;
    default:
      state.status satisfies never;
      throw new Error('unreachable');
  }
}

/**
 * Decides whether a slot can go from every attempt that worked in it: the newest decides as one run would, and an older one keeps it only while it still needs it, since a failed attempt that a retry followed has handed the slot on.
 * @param attempts The run the folder is named by and its retries, oldest first.
 * @returns True when the slot can be removed.
 */
function chainFinished(attempts: readonly RunState[]): boolean {
  return attempts.every(
    (attempt, index) =>
      finishedWith(attempt) || (attempt.status === 'failed' && index < attempts.length - 1),
  );
}

/**
 * Tells whether a folder has sat untouched for longer than the orphan age; a folder that cannot be read counts as fresh, so it is kept.
 * @param path The folder.
 * @returns True when it is older than a day.
 */
async function stale(path: string): Promise<boolean> {
  const found = await fromPromise(
    () => stat(path),
    () => undefined,
  );
  return found.ok && Date.now() - found.value.mtimeMs > orphanAge;
}

/**
 * Removes one slot through the slot service, counting a failure instead of stopping.
 * @param slots The slot service.
 * @param id The run the slot belongs to.
 * @returns True when the slot is gone.
 */
async function removed(slots: Pick<Slots, 'remove'>, id: RunId): Promise<boolean> {
  return (
    await fromPromise(
      () => slots.remove(id),
      () => undefined,
    )
  ).ok;
}

/**
 * One sweep pass: lists the slot folders, reads the runs they belong to, and removes the slots no run can need again, up to the bound; a folder named by a run id with no row goes once it is a day old, a folder not named by a run id is never removed. Safe beside another worker's pass, since a remove is idempotent and only finished runs are chosen.
 * @param database The worker's database.
 * @param options The folder, the slot service, the slot_days reader and the bounds.
 * @returns What the pass did, or the problem that stopped it.
 */
export async function sweepSlots(
  database: Database,
  options: SweepOptions,
): Promise<Result<SweepTally, Problems>> {
  const slotDays = await options.slotDays();
  if (!slotDays.ok) return slotDays;
  const names = await listFolders(options.folder, options.limits.listed);
  if (!names.ok) return err([names.error]);
  const ids = names.value.flatMap((name) => {
    const parsed = runId.safeParse(name);
    return parsed.success ? [parsed.data] : [];
  });
  const states = await statesOf(database, ids, slotDays.value);
  if (!states.ok) return err([states.error]);
  const tally = { removed: 0, kept: names.value.length - ids.length, failed: 0 };
  for (const id of ids) {
    const attempts = states.value.get(id);
    const done =
      attempts === undefined ? await stale(join(options.folder, id)) : chainFinished(attempts);
    if (!done || tally.removed + tally.failed >= options.limits.removals) tally.kept += 1;
    else if (await removed(options.slots, id)) tally.removed += 1;
    else tally.failed += 1;
  }
  return ok(tally);
}

/**
 * Sweeps slots until the signal aborts: the first pass a minute after start, then one an hour, each logged with its counts.
 * @param pass One sweep pass.
 * @param signal Stops the loop.
 * @param logger Where each pass is logged.
 * @param intervals When the first pass runs and how often after it, in milliseconds.
 * @returns Once the signal aborted.
 */
export async function sweepLoop(
  pass: () => Promise<Result<SweepTally, Problems>>,
  signal: AbortSignal,
  logger: Logger,
  intervals: { readonly start: number; readonly every: number } = sweepIntervals,
): Promise<void> {
  const wait = (milliseconds: number) =>
    fromPromise(
      () => sleep(milliseconds, undefined, { signal }),
      () => undefined,
    );
  await wait(intervals.start);
  while (!signal.aborted) {
    const swept = await pass();
    if (swept.ok) logger.log('info', 'slots swept', { ...swept.value });
    if (!swept.ok)
      logger.log('warn', 'slot sweep failed', { codes: swept.error.map((found) => found.code) });
    await wait(intervals.every);
  }
}
