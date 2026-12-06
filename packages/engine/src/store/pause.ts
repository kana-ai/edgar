import {
  err,
  ok,
  problem,
  type MemberId,
  type Problem,
  type Result,
  type RunId,
} from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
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

/** A card family an open pause lets start: its project's name and the card as the tracker names it. */
export interface AllowedCard {
  readonly project: string;
  readonly ticket: string;
}

/** Whether new work is paused, the card families the open pause lets start, oldest first, with how many new runs wait and how many runs carry on, and the last pauses, newest first. */
export interface PauseState {
  readonly open: PauseRecord | undefined;
  readonly allowed: readonly AllowedCard[];
  readonly waiting: number;
  readonly running: number;
  readonly lately: readonly PauseRecord[];
}

/** The name shown for a pause made through the server's own command line, which no member signs. */
const serverName = 'the server';

/** How many past pauses the state lists. */
const latelyCount = 10;

/** How many worker process crashes inside the crash window pause new work. */
const crashLimit = 4;

/** The crash window, in minutes. */
const crashMinutes = 30;

/**
 * Pauses new work: from now on no run that never started is claimed, until someone resumes; the audit records it, and nobody is told.
 * @param open The action's transaction.
 * @param member Who pauses, or null for the server's own command line.
 * @param reason Why, in their words.
 * @returns The pause's id, or error_work_paused when new work is paused already.
 */
export async function pauseWork(
  open: DatabaseTransaction,
  member: MemberId | null,
  reason: string,
): Promise<Result<string, Problem>> {
  const inserted = await sql<{ id: string }>`
    INSERT INTO pauses (paused_by, reason) VALUES (${member}, ${reason})
    ON CONFLICT ((true)) WHERE resumed_at IS NULL DO NOTHING
    RETURNING id`.execute(open);
  const [row] = inserted.rows;
  if (row === undefined) return err(problem(errors, 'error_work_paused'));
  await recordAudit(open, {
    actor: member,
    action: 'work.paused',
    target: 'workspace',
    detail: { reason },
  });
  return ok(row.id);
}

/**
 * Resumes new work: the open pause is closed, and runs that waited are claimed again; the audit records it, and nobody is told.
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
  if (closed.length === 0) return err(problem(errors, 'error_work_not_paused'));
  await recordAudit(open, {
    actor: member,
    action: 'work.resumed',
    target: 'workspace',
    detail: {},
  });
  return ok(undefined);
}

/** A run's card family: the run's project and the card as the tracker names it. */
interface CardFamily {
  readonly project: string;
  readonly ticket: string;
}

/**
 * Lists the projects a card family reaches: its own project first, then every other project where one of its runs started a part of a change across repositories.
 * @param open The action's transaction.
 * @param family The card's project and the card.
 * @returns The projects, the family's own first.
 */
async function reachOf(open: DatabaseTransaction, family: CardFamily): Promise<readonly string[]> {
  const parts = await sql<{ project_id: string }>`
    SELECT DISTINCT p.project_id FROM runs p
    WHERE p.ticket = ${family.ticket} AND p.project_id <> ${family.project}::uuid
      AND EXISTS (
        SELECT 1 FROM runs r
        WHERE r.project_id = ${family.project}::uuid AND r.ticket = ${family.ticket}
          AND p.trigger_key LIKE 'part:' || r.id::text || ':%'
      )`.execute(open);
  return [family.project, ...parts.rows.map((row) => row.project_id)];
}

/**
 * Reads the card family of a run and the open pause.
 * @param open The action's transaction.
 * @param run A run of the card.
 * @returns The family and the open pause's id, or error_run_not_found, error_run_without_card or error_work_not_paused.
 */
async function familyUnderPause(
  open: DatabaseTransaction,
  run: RunId,
): Promise<Result<{ readonly family: CardFamily; readonly pause: string }, Problem>> {
  const card = await open
    .selectFrom('runs')
    .select(['project_id', 'ticket'])
    .where('id', '=', run)
    .executeTakeFirst();
  if (card === undefined) return err(problem(errors, 'error_run_not_found', { run }));
  if (card.ticket === null) return err(problem(errors, 'error_run_without_card', { run }));
  const pause = await openPause(open);
  if (pause === undefined) return err(problem(errors, 'error_work_not_paused'));
  return ok({ family: { project: card.project_id, ticket: card.ticket }, pause });
}

/**
 * Reads the open pause and locks it, so every writer of its allowances, and a resume, runs one after another: a take-back of every card cannot miss an allowance a move is carrying, and an allow cannot add to a pause a resume is closing.
 * @param open The action's transaction.
 * @returns Its id, or undefined when nothing is paused.
 */
async function openPause(open: DatabaseTransaction): Promise<string | undefined> {
  const row = await open
    .selectFrom('pauses')
    .select('id')
    .where('resumed_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  return row?.id;
}

/**
 * Adds the card of one run to the families the open pause lets start: every run of that card in its project, its first run, its retries and the runs it starts again, and the runs of the parts it started in other projects, is claimed while every card not in the list stays paused. The families allowed before stay, each can run at the same time, and adding a family that is allowed already changes nothing; the audit row says whether it changed anything.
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
  const found = await familyUnderPause(open, run);
  if (!found.ok) return found;
  const { family, pause } = found.value;
  const projects = await reachOf(open, family);
  const added = await open
    .insertInto('pause_allowances')
    .values(
      projects.map((project) => ({ pause_id: pause, project_id: project, ticket: family.ticket })),
    )
    .onConflict((conflict) => conflict.doNothing())
    .returning('pause_id')
    .execute();
  await recordAudit(open, {
    actor: member,
    action: 'work.allowed',
    target: 'workspace',
    detail: { run, ticket: family.ticket, changed: added.length > 0 },
  });
  return ok(undefined);
}

/**
 * Carries the open pause's allowance of a card that moved to another project along with it, with when it was allowed: the allowance names the card in its project, so the run the move starts there is claimed as the card's other runs are. Only that family moves; the other families, or no pause, are left as they are, and when the card is allowed in the project it moves to already, the one allowance there stays.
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
  card: CardFamily,
  to: string,
  run: RunId,
): Promise<void> {
  const pause = await openPause(open);
  if (pause === undefined) return;
  const moved = await sql<{ moved: number }>`
    WITH taken AS (
      DELETE FROM pause_allowances
      WHERE pause_id = ${pause}::uuid AND project_id = ${card.project}::uuid AND ticket = ${card.ticket}
      RETURNING pause_id, created_at
    ), placed AS (
      INSERT INTO pause_allowances (pause_id, project_id, ticket, created_at)
      SELECT pause_id, ${to}::uuid, ${card.ticket}, created_at FROM taken
      ON CONFLICT DO NOTHING
    )
    SELECT count(*)::int AS moved FROM taken`.execute(open);
  if ((moved.rows[0]?.moved ?? 0) === 0) return;
  await recordAudit(open, {
    actor: null,
    action: 'work.allowed',
    target: 'workspace',
    detail: { run, ticket: card.ticket, changed: true },
  });
}

/**
 * Lets the run a card starts in another project for one part of a change across repositories start while the open pause allows that card: the card keeps its allowance in its own project and gains the same one, with when it was allowed, in the part's project. A card the pause holds, or no pause, changes nothing, and a part's project that has the card allowed already keeps its one allowance.
 * @param open The part's transaction.
 * @param card The card's project and the card.
 * @param card.project The project of the run that planned the change.
 * @param card.ticket The card.
 * @param to The part's project.
 * @param run The part's run.
 * @returns Nothing.
 */
export async function shareCard(
  open: DatabaseTransaction,
  card: CardFamily,
  to: string,
  run: RunId,
): Promise<void> {
  const pause = await openPause(open);
  if (pause === undefined) return;
  const shared = await sql<{ shared: number }>`
    WITH placed AS (
      INSERT INTO pause_allowances (pause_id, project_id, ticket, created_at)
      SELECT pause_id, ${to}::uuid, ticket, created_at FROM pause_allowances
      WHERE pause_id = ${pause}::uuid AND project_id = ${card.project}::uuid AND ticket = ${card.ticket}
      ON CONFLICT DO NOTHING
      RETURNING 1
    )
    SELECT count(*)::int AS shared FROM placed`.execute(open);
  if ((shared.rows[0]?.shared ?? 0) === 0) return;
  await recordAudit(open, {
    actor: null,
    action: 'work.allowed',
    target: 'workspace',
    detail: { run, ticket: card.ticket, changed: true, partOf: card.project },
  });
}

/**
 * Takes back every card family the open pause lets start, so the pause holds every card again; the audit row says whether any was allowed.
 * @param open The action's transaction.
 * @param member Who takes them back, or null for the server's own command line.
 * @returns Nothing, or error_work_not_paused.
 */
async function disallowEveryCard(
  open: DatabaseTransaction,
  member: MemberId | null,
): Promise<Result<void, Problem>> {
  const pause = await openPause(open);
  if (pause === undefined) return err(problem(errors, 'error_work_not_paused'));
  const taken = await open
    .deleteFrom('pause_allowances')
    .where('pause_id', '=', pause)
    .returning('ticket')
    .execute();
  await recordAudit(open, {
    actor: member,
    action: 'work.disallowed',
    target: 'workspace',
    detail: { changed: taken.length > 0 },
  });
  return ok(undefined);
}

/**
 * Takes back the card of one run from the families the open pause lets start, in its project and in every project where its runs started a part of a change, or every family when no run is named, so the pause holds those cards again.
 * @param open The action's transaction.
 * @param member Who takes it back, or null for the server's own command line.
 * @param run A run of the card to take back, or undefined for every family.
 * @returns Nothing, or error_work_not_paused, and for a run error_run_not_found, error_run_without_card or error_card_not_allowed when the pause does not allow that card in that run's project.
 */
export async function disallowCard(
  open: DatabaseTransaction,
  member: MemberId | null,
  run?: RunId,
): Promise<Result<void, Problem>> {
  if (run === undefined) return disallowEveryCard(open, member);
  const found = await familyUnderPause(open, run);
  if (!found.ok) return found;
  const { family, pause } = found.value;
  const taken = await open
    .deleteFrom('pause_allowances')
    .where('pause_id', '=', pause)
    .where('project_id', 'in', await reachOf(open, family))
    .where('ticket', '=', family.ticket)
    .returning('ticket')
    .execute();
  if (taken.length === 0)
    return err(problem(errors, 'error_card_not_allowed', { run, ticket: family.ticket }));
  await recordAudit(open, {
    actor: member,
    action: 'work.disallowed',
    target: 'workspace',
    detail: { run, ticket: family.ticket, changed: true },
  });
  return ok(undefined);
}

/**
 * Reads the card families the open pause lets start, oldest first, by their project's name and the card as the tracker names it.
 * @param database The database.
 * @returns The families, none when nothing is paused or the pause allows no card.
 */
async function allowedCards(database: Database): Promise<readonly AllowedCard[]> {
  return database
    .selectFrom('pause_allowances')
    .innerJoin('pauses', 'pauses.id', 'pause_allowances.pause_id')
    .innerJoin('projects', 'projects.id', 'pause_allowances.project_id')
    .select(['projects.name as project', 'pause_allowances.ticket'])
    .where('pauses.resumed_at', 'is', null)
    .orderBy('pause_allowances.created_at')
    .orderBy('projects.name')
    .orderBy('pause_allowances.ticket')
    .execute();
}

/**
 * Reads whether new work is paused, the card families the open pause lets start, how many runs that never started wait and how many runs carry on, and the last pauses with the names of who paused and resumed them.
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
    allowedCards(database),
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

/**
 * Pauses new work once worker processes crashed as often as the crash limit within the crash window since the last resume. A crash is a worker that marked the run it held crashed as its process ended on a bug, counted once per worker, so a run that failed is never one. The pause is the server's, and one paused health notice for each such pause tells the admins.
 * @param database The worker's database.
 * @returns 1 as `checked` when it paused new work, else 0, or the database failure.
 */
export async function breakOnCrashes(
  database: Database,
): Promise<Result<{ readonly checked: number }, DatabaseFailure>> {
  return transaction(database, async (open) => {
    const counted = await sql<{ readonly crashes: number }>`
      SELECT count(DISTINCT e.data->>'worker')::int AS crashes FROM step_events e
      WHERE e.type = 'run_crashed' AND e.at > now() - make_interval(mins => ${crashMinutes})
        AND e.at > COALESCE((SELECT max(resumed_at) FROM pauses), '-infinity'::timestamptz)`.execute(
      open,
    );
    const crashes = counted.rows[0]?.crashes ?? 0;
    if (crashes < crashLimit) return ok({ checked: 0 });
    const reason = `${crashes} worker processes crashed within ${crashMinutes} minutes`;
    const paused = await pauseWork(open, null, reason);
    if (!paused.ok) return ok({ checked: 0 });
    await enqueueHealth(open, {
      runId: null,
      dedupeKey: `health:paused:crashes:${paused.value}`,
      event: 'admin_problem',
      state: 'paused',
      summary: `New work is paused: ${reason}. Runs under way carry on.`,
    });
    return ok({ checked: 1 });
  });
}
