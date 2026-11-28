import { ok, type Problem, type Result } from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import type { RuntimeEvent } from '../port/types';
import type { Redact } from './redact';
import { spillOutput, type Spilled } from './spill';

/** Where a session's transcript goes. */
export interface TranscriptTarget {
  readonly database: Database;
  readonly sessionId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly runFolder: string;
  readonly redact: Redact;
}

const fieldsSchema: z.ZodType<Record<string, JsonValue>> = z.record(z.string(), z.json());

/**
 * Records a spilled output as an artifact of the run, once per path.
 * @param open The open transaction.
 * @param target The transcript target.
 * @param spilled The spilled file.
 * @returns The artifact id.
 */
async function artifactOf(
  open: DatabaseTransaction,
  target: TranscriptTarget,
  spilled: Spilled,
): Promise<string> {
  await sql`
    INSERT INTO artifacts (run_id, step_id, kind, path, sha256, bytes)
    VALUES (${target.runId}, ${target.stepId}, 'file', ${spilled.path}, ${spilled.sha256}, ${spilled.bytes})
    ON CONFLICT (run_id, path) DO NOTHING`.execute(open);
  const row = await open
    .selectFrom('artifacts')
    .select('id')
    .where('run_id', '=', target.runId)
    .where('path', '=', spilled.path)
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Appends one event as the next row of the session's transcript; the session row's lock orders concurrent writers, so numbers never collide.
 * @param open The open transaction.
 * @param target The transcript target.
 * @param type The event type.
 * @param data The redacted event data.
 * @returns The event's number.
 */
async function append(
  open: DatabaseTransaction,
  target: TranscriptTarget,
  type: RuntimeEvent['type'],
  data: JsonValue,
): Promise<number> {
  await sql`SELECT id FROM sessions WHERE id = ${target.sessionId} FOR UPDATE`.execute(open);
  const row = await sql<{ n: number }>`
    INSERT INTO session_events (session_id, n, type, data)
    SELECT ${target.sessionId}, coalesce(max(n), 0) + 1, ${type}, ${JSON.stringify(data)}::jsonb
    FROM session_events WHERE session_id = ${target.sessionId}
    RETURNING n`.execute(open);
  return row.rows[0]?.n ?? 0;
}

/**
 * Writes one runtime event to the transcript, the one write path: everything is redacted, a turn's failure keeps its code, kind, retry, progress and message but never its cause, and a tool output over the limit spills to an artifact whose path alone is journaled.
 * @param target The transcript target.
 * @param event The event.
 * @param output The tool output of a `tool.result`, when there is one.
 * @returns The event's number, or why it was not written.
 */
export async function writeEvent(
  target: TranscriptTarget,
  event: RuntimeEvent,
  output: string | null = null,
): Promise<Result<number, Problem | DatabaseFailure>> {
  const { type, ...fields } = event;
  const failure = event.type === 'turn.ended' ? event.failure : undefined;
  const journaled =
    failure === undefined
      ? fields
      : {
          ...fields,
          failure: {
            code: failure.code,
            kind: failure.kind,
            message: failure.message,
            retry: failure.retry,
            progress: failure.progress,
          },
        };
  const redactedOutput = output === null ? null : String(target.redact(output));
  const kept = redactedOutput === null ? null : await spillOutput(target.runFolder, redactedOutput);
  if (kept !== null && !kept.ok) return kept;
  const data = fieldsSchema.parse(target.redact(journaled));
  return transaction(target.database, async (open) => {
    const spilled = kept === null || 'inline' in kept.value ? undefined : kept.value.spilled;
    const keep =
      spilled === undefined
        ? { output: kept !== null && 'inline' in kept.value ? kept.value.inline : null }
        : { artifact: await artifactOf(open, target, spilled), path: spilled.path };
    return ok(await append(open, target, type, { ...data, ...(output === null ? {} : keep) }));
  });
}
