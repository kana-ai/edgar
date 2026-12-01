import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import type { Database, DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { enqueueHealth } from '../delivery/notify';
import { errors } from '../error';
import { recordAudit } from './audit';

/** One pause of new work: who paused it, when and why, and who resumed it when, if anyone has. */
export interface PauseRecord {
  readonly by: string;
  readonly at: Date;
  readonly reason: string;
  readonly resumedBy: string | null;
  readonly resumedAt: Date | null;
}

/** Whether new work is paused, with how many new runs wait and how many runs carry on, and the last pauses, newest first. */
export interface PauseState {
  readonly open: PauseRecord | undefined;
  readonly waiting: number;
  readonly running: number;
  readonly lately: readonly PauseRecord[];
}

/** The name shown for a pause made through the server's own command line, which no member signs. */
const serverName = 'the server';

/** How many past pauses the state lists. */
const latelyCount = 10;

/**
 * Pauses new work: from now on no run that never started is claimed, until someone resumes; people hear of it by a paused health notice.
 * @param open The action's transaction.
 * @param member Who pauses, or null for the server's own command line.
 * @param reason Why, in their words.
 * @returns Nothing, or error_work_paused when new work is paused already.
 */
export async function pauseWork(
  open: DatabaseTransaction,
  member: MemberId | null,
  reason: string,
): Promise<Result<void, Problem>> {
  const inserted = await sql<{ id: string }>`
    INSERT INTO pauses (paused_by, reason) VALUES (${member}, ${reason})
    ON CONFLICT ((true)) WHERE resumed_at IS NULL DO NOTHING
    RETURNING id`.execute(open);
  const [row] = inserted.rows;
  if (row === undefined) return err(problem(errors, 'error_work_paused'));
  await enqueueHealth(open, {
    runId: null,
    dedupeKey: `health:paused:${row.id}`,
    state: 'paused',
    summary: `New work is paused: ${reason}. Runs under way carry on.`,
  });
  await recordAudit(open, {
    actor: member,
    action: 'work.paused',
    target: 'workspace',
    detail: { reason },
  });
  return ok(undefined);
}

/**
 * Resumes new work: the open pause is closed, and runs that waited are claimed again; people hear of it by a paused health notice that says resumed.
 * @param open The action's transaction.
 * @param member Who resumes, or null for the server's own command line.
 * @returns Nothing, or error_work_not_paused when nothing is paused.
 */
export async function resumeWork(
  open: DatabaseTransaction,
  member: MemberId | null,
): Promise<Result<void, Problem>> {
  const closed = await open
    .updateTable('pauses')
    .set({ resumed_by: member, resumed_at: new Date() })
    .where('resumed_at', 'is', null)
    .returning('id')
    .execute();
  const [row] = closed;
  if (row === undefined) return err(problem(errors, 'error_work_not_paused'));
  await enqueueHealth(open, {
    runId: null,
    dedupeKey: `health:resumed:${row.id}`,
    state: 'paused',
    summary: 'New work is resumed.',
  });
  await recordAudit(open, {
    actor: member,
    action: 'work.resumed',
    target: 'workspace',
    detail: {},
  });
  return ok(undefined);
}

/**
 * Reads whether new work is paused, how many runs that never started wait and how many runs carry on, and the last pauses with the names of who paused and resumed them.
 * @param database The database.
 * @returns The state.
 */
export async function pauseState(database: Database): Promise<PauseState> {
  const [rows, counts] = await Promise.all([
    database
      .selectFrom('pauses')
      .leftJoin('members as pauser', 'pauser.id', 'pauses.paused_by')
      .leftJoin('members as resumer', 'resumer.id', 'pauses.resumed_by')
      .select([
        sql<string>`coalesce(pauser.display_name, ${serverName})`.as('by'),
        'pauses.paused_at as at',
        'pauses.reason',
        sql<
          string | null
        >`CASE WHEN pauses.resumed_at IS NULL THEN NULL ELSE coalesce(resumer.display_name, ${serverName}) END`.as(
          'resumedBy',
        ),
        'pauses.resumed_at as resumedAt',
      ])
      .orderBy('pauses.paused_at', 'desc')
      .orderBy('pauses.id', 'desc')
      .limit(latelyCount)
      .execute(),
    database
      .selectFrom('runs')
      .select([
        sql<number>`count(*) FILTER (WHERE status = 'pending' AND epoch = 0)::int`.as('waiting'),
        sql<number>`count(*) FILTER (WHERE status IN ('claimed', 'running'))::int`.as('running'),
      ])
      .executeTakeFirstOrThrow(),
  ]);
  const [first] = rows;
  return {
    open: first !== undefined && first.resumedAt === null ? first : undefined,
    waiting: counts.waiting,
    running: counts.running,
    lately: rows,
  };
}
