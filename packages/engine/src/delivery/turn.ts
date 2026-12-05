import type { RunId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';

/** A journal line that says a person sent the run back: it names the version its card comment then had. A new version that adopts the run, and a return an earlier release wrote, name none, so they open no new turn. */
const sentBack = sql<boolean>`type = 'run_resumed' AND data->>'told' IS NOT NULL`;

/** The returns a run has had: how many, and the version of its card comment at the last of them. */
interface Turn {
  readonly times: number;
  readonly told: number;
}

/**
 * Reads which turn a run is in: a run has one for its start and one for each time a person sent it back.
 * @param open The caller's transaction.
 * @param run The run.
 * @returns Its returns, and what its card had been told by the last; zero for a run never sent back.
 */
export async function turnOf(open: DatabaseTransaction, run: RunId): Promise<Turn> {
  return open
    .selectFrom('step_events')
    .select([
      sql<number>`count(*)::int`.as('times'),
      sql<number>`coalesce(max((data->>'told')::int), 0)`.as('told'),
    ])
    .where('run_id', '=', run)
    .where(sentBack)
    .executeTakeFirstOrThrow();
}

/**
 * Keys what a run tells when it stops, so it is told once in each of its turns.
 * @param open The transaction that stops the run.
 * @param run The run.
 * @param name What is told.
 * @returns The dedupe key.
 */
export async function stopKey(
  open: DatabaseTransaction,
  run: RunId,
  name: 'ended' | 'requester-ended',
): Promise<string> {
  const { times } = await turnOf(open, run);
  return times === 0 ? `${run}:${name}` : `${run}:${name}:${times}`;
}

/**
 * Says, inside a query over a run's messages, whether each was queued in the same turn as one of them: no person sent the run back between the two.
 * shortcut: both are dated by the start of their transaction, so a stop and a return that begin in the same moment can count as one turn, which skips that stop's chat notice; number the messages by turn once that happens.
 * @param run The run.
 * @param message The message's id.
 * @returns The condition.
 */
export function sameTurn(run: RunId, message: string): RawBuilder<boolean> {
  return sql<boolean>`NOT EXISTS (
    SELECT FROM step_events, outbox AS own
    WHERE own.id = ${message} AND step_events.run_id = ${run} AND ${sentBack}
      AND step_events.at > least(outbox.created_at, own.created_at)
      AND step_events.at <= greatest(outbox.created_at, own.created_at)
  )`;
}

/**
 * Says, inside a query over a run's messages, whether each was queued in the run's current turn: no person sent the run back after it.
 * shortcut: dated by the start of its transaction like `sameTurn`, so a message and a return that begin in the same moment count as one turn; number the messages by turn once that happens.
 * @param run The run.
 * @returns The condition.
 */
export function thisTurn(run: RunId): RawBuilder<boolean> {
  return sql<boolean>`NOT EXISTS (
    SELECT FROM step_events
    WHERE step_events.run_id = ${run} AND ${sentBack} AND step_events.at > outbox.created_at
  )`;
}
