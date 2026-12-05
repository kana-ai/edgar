import {
  err,
  ok,
  problem,
  type MemberId,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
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

/** The one card an open pause lets start: its project's name and the card as the tracker names it. */
export interface AllowedCard {
  readonly project: string;
  readonly ticket: string;
}

/** Whether new work is paused, the card the open pause lets start, with how many new runs wait and how many runs carry on, and the last pauses, newest first. */
export interface PauseState {
  readonly open: PauseRecord | undefined;
  readonly allowed: AllowedCard | undefined;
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
 * Lets the open pause start the card of one run: every run of that card in its project, its first run, its retries and the runs it starts again, is claimed while every other card stays paused; it replaces a card allowed before.
 * @param open The action's transaction.
 * @param member Who allows it, or null for the server's own command line.
 * @param run A run of the card.
 * @returns Nothing, or error_run_not_found, error_run_without_card or error_work_not_paused.
 */
export async function allowCard(
  open: DatabaseTransaction,
  member: MemberId | null,
  run: RunId,
): Promise<Result<void, Problem>> {
  const card = await open
    .selectFrom('runs')
    .select(['project_id', 'ticket'])
    .where('id', '=', run)
    .executeTakeFirst();
  if (card === undefined) return err(problem(errors, 'error_run_not_found', { run }));
  if (card.ticket === null) return err(problem(errors, 'error_run_without_card', { run }));
  const allowed = await open
    .updateTable('pauses')
    .set({ allowed_project_id: card.project_id, allowed_ticket: card.ticket })
    .where('resumed_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (allowed === undefined) return err(problem(errors, 'error_work_not_paused'));
  await recordAudit(open, {
    actor: member,
    action: 'work.allowed',
    target: 'workspace',
    detail: { run, ticket: card.ticket },
  });
  return ok(undefined);
}

/**
 * Carries the open pause's allowance along with a card that moved to another project: the allowance names the card in its project, so the run the move starts there is claimed as the card's other runs are; an allowance of another card, or no pause, is left as it is.
 * @param open The move's transaction.
 * @param card The card's project before the move, and the card.
 * @param card.project The project the card leaves.
 * @param card.ticket The card.
 * @param to The project the card moves to.
 * @param run The run the move started.
 * @returns Nothing.
 */
export async function followCard(
  open: DatabaseTransaction,
  card: { readonly project: string; readonly ticket: string },
  to: string,
  run: RunId,
): Promise<void> {
  const followed = await open
    .updateTable('pauses')
    .set({ allowed_project_id: to })
    .where('resumed_at', 'is', null)
    .where('allowed_project_id', '=', card.project)
    .where('allowed_ticket', '=', card.ticket)
    .returning('id')
    .executeTakeFirst();
  if (followed === undefined) return;
  await recordAudit(open, {
    actor: null,
    action: 'work.allowed',
    target: 'workspace',
    detail: { run, ticket: card.ticket },
  });
}

/**
 * Takes back the card the open pause let start, so the pause holds every card again.
 * @param open The action's transaction.
 * @param member Who takes it back, or null for the server's own command line.
 * @returns Nothing, or error_work_not_paused.
 */
export async function disallowCard(
  open: DatabaseTransaction,
  member: MemberId | null,
): Promise<Result<void, Problem>> {
  const cleared = await open
    .updateTable('pauses')
    .set({ allowed_project_id: null, allowed_ticket: null })
    .where('resumed_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (cleared === undefined) return err(problem(errors, 'error_work_not_paused'));
  await recordAudit(open, {
    actor: member,
    action: 'work.disallowed',
    target: 'workspace',
    detail: {},
  });
  return ok(undefined);
}

/**
 * Reads the card the open pause lets start, by its project's name and the card as the tracker names it.
 * @param database The database.
 * @returns The card, or undefined when nothing is paused or the pause allows no card.
 */
async function allowedCard(database: Database): Promise<AllowedCard | undefined> {
  const row = await database
    .selectFrom('pauses')
    .innerJoin('projects', 'projects.id', 'pauses.allowed_project_id')
    .select(['projects.name as project', 'pauses.allowed_ticket as ticket'])
    .where('pauses.resumed_at', 'is', null)
    .executeTakeFirst();
  return row === undefined || row.ticket === null
    ? undefined
    : { project: row.project, ticket: row.ticket };
}

/**
 * Reads whether new work is paused, the card the open pause lets start, how many runs that never started wait and how many runs carry on, and the last pauses with the names of who paused and resumed them.
 * @param database The database.
 * @returns The state.
 */
export async function pauseState(database: Database): Promise<PauseState> {
  const [rows, counts, allowed] = await Promise.all([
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
        sql<number>`count(*) FILTER (WHERE status = 'pending' AND NOT EXISTS (SELECT 1 FROM steps s WHERE s.run_id = runs.id))::int`.as(
          'waiting',
        ),
        sql<number>`count(*) FILTER (WHERE status IN ('claimed', 'running'))::int`.as('running'),
      ])
      .executeTakeFirstOrThrow(),
    allowedCard(database),
  ]);
  const [first] = rows;
  return {
    open: first !== undefined && first.resumedAt === null ? first : undefined,
    allowed,
    waiting: counts.waiting,
    running: counts.running,
    lately: rows,
  };
}
