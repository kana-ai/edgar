import { epoch, projectId, runId, type ProjectId, type WorkerId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import { underSpendCaps, type SpendCaps } from '../budget/caps';
import type { Workflow } from '../steps/define';
import { insertEvent } from './guard';
import { holdLease, newLeaseToken, type Fence } from './leases';

/** At most `limit` runs of a workflow held at once while none of their steps reached stage `below`, such as card runs still in triage. */
export interface StageCap {
  readonly workflow: string;
  readonly below: number;
  readonly limit: number;
}

/** One claim pass: who claims, how many slots are free, where the rotation resumes, which workflow shapes this release runs, the stage cap it keeps, if any, and the workspace's money caps, if any. */
export interface ClaimRequest {
  readonly workerId: WorkerId;
  readonly free: number;
  readonly after: ProjectId | null;
  readonly workflows: readonly Pick<Workflow, 'name' | 'fingerprint'>[];
  readonly release: string;
  readonly cap?: StageCap | undefined;
  readonly spend?: SpendCaps | undefined;
}

/** The lock that serializes capped claims across workers, so two passes never both see a free place under the cap. */
const capLock = 4_100_001;

/** The lock between claim passes and a claim hold: every pass takes it shared, a hold takes it alone. */
export const holdLock = 4_100_002;

/** A run this worker now holds, with the fence its writes carry. */
export interface ClaimedRun {
  readonly projectId: ProjectId;
  readonly fence: Fence;
}

/** A claimed run row and its place in the rotation. */
export interface ClaimRow {
  readonly id: string;
  readonly project_id: string;
  readonly epoch: number;
  readonly event_count: number;
  readonly place: number;
}

/**
 * Tells, in SQL, whether a run is under the cap: a run of the capped workflow with no step at or past the cap's stage.
 * @param run The run's alias.
 * @param cap The stage cap; with none, no run is.
 * @returns The condition.
 */
function underCap(run: string, cap: StageCap | undefined): RawBuilder<boolean> {
  if (cap === undefined) return sql<boolean>`false`;
  const alias = sql.ref(run);
  return sql<boolean>`(${alias}.workflow = ${cap.workflow} AND NOT EXISTS (SELECT 1 FROM steps s WHERE s.run_id = ${alias}.id AND s.stage >= ${cap.below}))`;
}

/**
 * The claim statement: the first ready run of each project, resumed runs first, then by priority, then oldest ready; the projects' runs go by priority, and in rotation at equal priority; picked without locks, then locked with SKIP LOCKED so a claim locks only the runs it returns; a run a cancel was asked for is never claimed, no run at all is claimed while an Admin's claim hold is open, and while an Admin's pause is open, or the spend of the UTC day or month reached its cap, neither is a run that never started (one with no step yet, whatever its epoch, since adopting a pending run on a deploy raises its epoch without starting it), so new work waits and work under way carries on; a run of a card family the pause allows, a card in its project, is not held by the pause, though the spend caps and a claim hold still hold it. Under a stage cap, a run before the capped stage is passed over once the held runs before it and the ones this pass takes reach the limit, counted in that order.
 * @param request The claim pass.
 * @returns The statement; each row carries its place in the claim order.
 */
export function claimStatement(request: ClaimRequest): RawBuilder<ClaimRow> {
  const names = request.workflows.map((workflow) => workflow.name);
  const fingerprints = request.workflows.map((workflow) => workflow.fingerprint);
  const limit = request.cap?.limit ?? 0;
  return sql<ClaimRow>`
    WITH held AS (
      SELECT count(*)::int AS n FROM runs b
      WHERE b.status IN ('claimed', 'running') AND ${underCap('b', request.cap)}
    ), picked AS (
      SELECT x.id, x.capped, row_number() OVER (ORDER BY x.priority, coalesce(p.id <= ${request.after}::uuid, false), p.id) AS place
      FROM projects p
      CROSS JOIN LATERAL (
        SELECT r.id, r.priority, ${underCap('r', request.cap)} AS capped FROM runs r
        WHERE r.project_id = p.id AND r.status = 'pending' AND r.ready_at <= now() AND r.cancel_requested_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM claim_holds h WHERE h.released_at IS NULL)
          AND (EXISTS (SELECT 1 FROM steps s WHERE s.run_id = r.id) OR (NOT EXISTS (SELECT 1 FROM pauses z WHERE z.resumed_at IS NULL AND NOT EXISTS (SELECT 1 FROM pause_allowances a WHERE a.pause_id = z.id AND a.project_id = r.project_id AND a.ticket = r.ticket)) AND ${underSpendCaps(request.spend)}))
          AND (r.workflow, r.workflow_fingerprint) IN (SELECT * FROM unnest(${names}::text[], ${fingerprints}::text[]))
          AND NOT (${underCap('r', request.cap)} AND (SELECT n FROM held) >= ${limit})
        ORDER BY (r.epoch > 0) DESC, r.priority, r.ready_at, r.id
        LIMIT 1
      ) x
      WHERE p.archived_at IS NULL
    ), candidates AS (
      SELECT id, place FROM (
        SELECT picked.id, picked.place, picked.capped,
          count(*) FILTER (WHERE picked.capped) OVER (ORDER BY picked.place) AS nth
        FROM picked
      ) q
      WHERE NOT q.capped OR q.nth + (SELECT n FROM held) <= ${limit}
      ORDER BY place
      LIMIT ${request.free}
    ), locked AS (
      SELECT r.id, c.place FROM runs r JOIN candidates c ON c.id = r.id
      WHERE r.status = 'pending' AND r.cancel_requested_at IS NULL
      FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE runs r SET status = 'claimed', epoch = r.epoch + 1, event_count = r.event_count + 1, updated_at = now()
    FROM locked WHERE r.id = locked.id
    RETURNING r.id, r.project_id, r.epoch, r.event_count, locked.place::int AS place`;
}

/**
 * Claims up to `free` ready runs, one per project per pass, by priority and in rotation at equal priority, resumed runs first within a project, and leases each; a pass under a stage cap waits for any other capped pass first. Each pass first takes {@link holdLock} shared, so a claim hold waits for it and it waits for a hold being made; it takes the hold lock before the cap lock, always in that order, and a hold takes only the hold lock, so the two never deadlock.
 * @param transaction The claim's transaction.
 * @param request The claim pass.
 * @returns The claimed runs in claim order; the last one's project is where the next pass resumes.
 */
export async function claimRuns(
  transaction: DatabaseTransaction,
  request: ClaimRequest,
): Promise<readonly ClaimedRun[]> {
  if (request.free < 1 || request.workflows.length === 0) return [];
  await sql`SELECT pg_advisory_xact_lock_shared(${holdLock})`.execute(transaction);
  if (request.cap !== undefined)
    await sql`SELECT pg_advisory_xact_lock(${capLock})`.execute(transaction);
  const claimed = await claimStatement(request).execute(transaction);
  const runs: ClaimedRun[] = [];
  for (const row of claimed.rows.toSorted((left, right) => left.place - right.place)) {
    runs.push(await lease(transaction, request, row));
  }
  return runs;
}

/**
 * Leases one claimed run and journals the claim at the position the claim took.
 * @param transaction The claim's transaction.
 * @param request The claim pass.
 * @param row The claimed run row.
 * @returns The claimed run with its fence.
 */
async function lease(
  transaction: DatabaseTransaction,
  request: ClaimRequest,
  row: ClaimRow,
): Promise<ClaimedRun> {
  const fence: Fence = {
    runId: runId.parse(row.id),
    workerId: request.workerId,
    epoch: epoch.parse(row.epoch),
    token: newLeaseToken(),
  };
  await holdLease(transaction, fence);
  await insertEvent(transaction, {
    runId: fence.runId,
    n: row.event_count,
    epoch: row.epoch,
    stepId: null,
    actor: { kind: 'worker', id: request.workerId },
    release: request.release,
    event: { type: 'run_claimed', data: { worker: request.workerId } },
  });
  return { projectId: projectId.parse(row.project_id), fence };
}
