import { ok, runId, type Result, type RunId } from '@edgar/core';
import { read, transaction, type Database, type DatabaseFailure } from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';

/** The part of a run's input that says the team started it: a team member wrote its card, or a feeder that trusts its machine-written items started it. */
const TeamRun = z.object({ trust: z.literal('team') });

/** A run's lease: its project and the slot of the project's stack pool it holds. */
export interface StackLease {
  readonly project: string;
  readonly slot: number;
}

/** What a run asks a lease for: its project, the run, and how many slots the project's pool has. */
export interface LeaseRequest {
  readonly project: string;
  readonly run: RunId;
  readonly pool: number;
}

/**
 * Reads the lease a run holds.
 * @param database The database.
 * @param run The run.
 * @returns The lease, undefined when the run holds none, or the database failure.
 */
export function heldLease(
  database: Database,
  run: RunId,
): Promise<Result<StackLease | undefined, DatabaseFailure>> {
  return read(database, (open) =>
    open
      .selectFrom('stack_leases')
      .select(['project', 'slot'])
      .where('run_id', '=', run)
      .executeTakeFirst(),
  );
}

/**
 * Says whether the team started a run, the only runs a stack may run code from.
 * @param database The database.
 * @param run The run.
 * @returns True for a run whose input names team trust, false for any other run or none, or the database failure.
 */
export async function teamRun(
  database: Database,
  run: RunId,
): Promise<Result<boolean, DatabaseFailure>> {
  const found = await read(database, (open) =>
    open.selectFrom('runs').select('input').where('id', '=', run).executeTakeFirst(),
  );
  return found.ok ? ok(TeamRun.safeParse(found.value?.input).success) : found;
}

/** How many retries deep a lease's chain is followed, as the slot sweep does. */
const retryDepth = 20;

/** Holds for a lease no run still needs: its run and every retry after it ended. A retry works in the checkout of the run it retries, under that run's lease, so a failed run's slot stays in use while its retry goes. */
const endedHolder = sql<boolean>`stack_leases.run_id IN (
    SELECT leased.run_id FROM stack_leases AS leased
    WHERE NOT EXISTS (
      WITH RECURSIVE chain (id, depth) AS (
        SELECT leased.run_id, 0
        UNION ALL
        SELECT runs.id, chain.depth + 1 FROM chain JOIN runs ON runs.retry_of = chain.id
        WHERE chain.depth < ${retryDepth}
      )
      SELECT 1 FROM chain JOIN runs ON runs.id = chain.id
      WHERE runs.status NOT IN ('succeeded', 'failed', 'cancelled')))`;

/**
 * Leases a run the lowest free slot of its project's pool, or hands back the slot it already holds; a slot another worker takes at the same moment is skipped, so no slot is leased twice. A slot still leased to a run that ended, with every retry of it, counts as free, since a worker that restarted during that run never freed it, and the next stack on the slot reuses its compose project.
 * @param database The database.
 * @param request The project, the run and the pool size.
 * @returns The slot, undefined when every slot is leased, or the database failure.
 */
export function leaseSlot(
  database: Database,
  request: LeaseRequest,
): Promise<Result<number | undefined, DatabaseFailure>> {
  const { project, run, pool } = request;
  return transaction(database, async (open) => {
    await open
      .deleteFrom('stack_leases')
      .where('project', '=', project)
      .where(endedHolder)
      .execute();
    for (let attempt = 0; attempt <= pool; attempt += 1) {
      const held = await open
        .selectFrom('stack_leases')
        .select('slot')
        .where('run_id', '=', run)
        .executeTakeFirst();
      if (held !== undefined) return ok(held.slot);
      const taken = await sql<{ readonly slot: number }>`
        INSERT INTO stack_leases (project, slot, run_id)
        SELECT ${project}, free.slot, ${run}
        FROM generate_series(1, ${pool}::integer) AS free (slot)
        WHERE NOT EXISTS (
          SELECT 1 FROM stack_leases AS leased
          WHERE leased.project = ${project} AND leased.slot = free.slot)
        ORDER BY free.slot
        LIMIT 1
        ON CONFLICT DO NOTHING
        RETURNING slot`.execute(open);
      const slot = taken.rows[0]?.slot;
      if (slot !== undefined) return ok(slot);
      const leased = await open
        .selectFrom('stack_leases')
        .select((count) => count.fn.countAll<number>().as('count'))
        .where('project', '=', project)
        .executeTakeFirstOrThrow();
      if (Number(leased.count) >= pool) return ok(undefined);
    }
    return ok(undefined);
  });
}

/**
 * Frees the slot a run holds, so another run can lease it; a run that holds none frees nothing.
 * @param database The database.
 * @param run The run.
 * @returns Nothing, or the database failure.
 */
export function freeSlot(database: Database, run: RunId): Promise<Result<void, DatabaseFailure>> {
  return transaction(database, async (open) => {
    await open.deleteFrom('stack_leases').where('run_id', '=', run).execute();
    return ok(undefined);
  });
}

/** The most stacks of ended runs one pass takes down, so a backlog drains over a few passes. */
const endedLimit = 50;

/** How long a waiting run must have run no agent step before its stack goes back: an hour, so a short wait between steps keeps it. */
const idleSeconds = 3600;

/** A lease whose run waits, on a person, a signal or the time, and has started no agent step for `idleSeconds`, so nothing uses its stack until it resumes. */
const idleHolder = sql<boolean>`EXISTS (
    SELECT 1 FROM runs
    WHERE runs.id = stack_leases.run_id AND runs.status = 'waiting'
      AND NOT EXISTS (
        SELECT 1 FROM steps
        WHERE steps.run_id = runs.id AND steps.kind = 'agent'
          AND coalesce(steps.finished_at, now()) > now() - make_interval(secs => ${idleSeconds})))`;

/**
 * Takes down the stack of each run a lease condition picks and frees its slot, at most `endedLimit` a pass.
 * @param database The database.
 * @param holder Which leases go.
 * @param release Takes a run's stack down and frees its slot.
 * @returns How many stacks it released, or the database failure.
 */
async function releaseWhere(
  database: Database,
  holder: typeof endedHolder,
  release: (run: RunId) => Promise<void>,
): Promise<Result<number, DatabaseFailure>> {
  const found = await read(database, (open) =>
    open
      .selectFrom('stack_leases')
      .select('stack_leases.run_id')
      .where(holder)
      .orderBy('stack_leases.run_id')
      .limit(endedLimit)
      .execute(),
  );
  if (!found.ok) return found;
  for (const { run_id } of found.value) await release(runId.parse(run_id));
  return ok(found.value.length);
}

/**
 * Takes down the stack of each run that ended while it still held a slot, as when its worker restarted before it could, and frees the slot; a running run's stack stays up, and so does the stack of a failed run whose retry still goes.
 * @param database The database.
 * @param release Takes a run's stack down and frees its slot, from the lease the database holds.
 * @returns How many stacks it released, or the database failure.
 */
export function releaseEnded(
  database: Database,
  release: (run: RunId) => Promise<void>,
): Promise<Result<number, DatabaseFailure>> {
  return releaseWhere(database, endedHolder, release);
}

/**
 * Takes down the stack of each run that waits with nothing running, as `idleHolder` says, such as one that follows another change for days or waits for its merge, and frees the slot for other runs; the run acquires a stack again before its next session or checks.
 * @param database The database.
 * @param release Gives the run's lease back and takes its stack down.
 * @returns How many stacks it released, or the database failure.
 */
export function releaseIdle(
  database: Database,
  release: (run: RunId) => Promise<void>,
): Promise<Result<number, DatabaseFailure>> {
  return releaseWhere(database, idleHolder, release);
}
