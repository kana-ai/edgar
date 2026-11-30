import { ok, type MicroUsd, type Problem, type Result, type SessionId } from '@edgar/core';
import type { DatabaseTransaction } from '@edgar/database';
import { sql } from 'kysely';
import { commit } from '../store/guard';
import { commitBase, type Execution, type StepRow } from './settle';
import type { OpenedSession } from './port';

/** A session the step opens or reopens: its id, the opened runtime, whether it resumes, and its hard cap. */
interface StartedSession {
  readonly id: SessionId;
  readonly opened: OpenedSession;
  readonly resumed: boolean;
  readonly cap: MicroUsd;
}

/**
 * Starts the step under the fence and opens its session row, or reopens the session a crash or a budget stop left, with the new cap.
 * @param open The transaction.
 * @param execution The execution.
 * @param row The step row.
 * @param session The session.
 * @param replaces The silent session a new one replaces, which is closed.
 * @returns The step row, running at its current attempt, or the refusal that rolls back.
 */
export async function startSession(
  open: DatabaseTransaction,
  execution: Execution,
  row: StepRow,
  session: StartedSession,
  replaces: SessionId | undefined,
): Promise<Result<StepRow, Problem>> {
  const started = await commit(open, {
    ...commitBase(execution),
    run: { from: 'running' },
    ...(row.status === 'pending'
      ? {
          step: {
            id: row.id,
            from: 'pending',
            to: 'running',
            set: { attempt: row.attempt + 1, started_at: sql<Date>`now()` },
          },
        }
      : {}),
    event: { type: 'step_started', data: { session: session.id, resumed: session.resumed } },
    unlessCancelled: true,
  });
  if (!started.ok) return started;
  await writeSession(open, execution, row, session, replaces);
  const attempt = row.status === 'pending' ? row.attempt + 1 : row.attempt;
  return ok({ ...row, status: 'running', attempt });
}

/**
 * Writes the step's session row: closes the silent session a new one replaces, then raises a resumed session's cap or inserts the new session.
 * @param open The transaction.
 * @param execution The execution.
 * @param row The step row.
 * @param session The session.
 * @param replaces The silent session a new one replaces.
 * @returns Once written.
 */
async function writeSession(
  open: DatabaseTransaction,
  execution: Execution,
  row: StepRow,
  session: StartedSession,
  replaces: SessionId | undefined,
): Promise<void> {
  if (replaces !== undefined)
    await open
      .updateTable('sessions')
      .set({ status: 'closed', outcome: 'cancelled', closed_at: sql<Date>`now()` })
      .where('id', '=', replaces)
      .execute();
  const opened = session.opened;
  await (session.resumed
    ? open
        .updateTable('sessions')
        .set({ cap_micro_usd: session.cap })
        .where('id', '=', session.id)
        .execute()
    : open
        .insertInto('sessions')
        .values({
          id: session.id,
          run_id: execution.fence.runId,
          step_id: row.id,
          runtime: opened.runtime,
          model: opened.model,
          prefix_sha256: Buffer.from(opened.prefixSha256, 'hex'),
          definition_sha256: Buffer.from(opened.definitionSha256, 'hex'),
          cap_micro_usd: session.cap,
        })
        .execute());
}
