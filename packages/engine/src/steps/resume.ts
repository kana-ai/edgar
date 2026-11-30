import {
  ok,
  sessionId as sessionIdSchema,
  type Problem,
  type Result,
  type SessionId,
  type StepId,
} from '@edgar/core';
import { read, type Database, type DatabaseFailure } from '@edgar/database';
import { writeEvent, type TranscriptTarget } from '@edgar/runtime';
import { z } from 'zod';
import type { StepRow } from './settle';

/** The fixed answer to a tool call a crash cut off. */
export const outcomeUnknownText = 'this call may have partly run; check before repeating it';

/** A tool call the transcript shows requested and never answered. */
interface Unanswered {
  readonly callId: string;
  readonly tool: string;
  readonly idempotent: boolean;
}

/** The open session of a step a crash or a budget stop interrupted, and whether the runtime may have kept its conversation: the model said something or asked for a tool, or a turn ended other than cancelled. */
export interface Resumed {
  readonly id: SessionId;
  readonly unanswered: readonly Unanswered[];
  readonly kept: boolean;
}

/** A resumed session whose conversation the runtime no longer has, and the step row it left running, so a new session takes the task. */
export interface Lost {
  readonly lost: SessionId;
  readonly row: StepRow;
}

const requested = z.object({ callId: z.string(), tool: z.string(), idempotent: z.boolean() });
const answered = z.object({ callId: z.string() });
const cancelledTurn = z.object({ outcome: z.literal('cancelled') });

/**
 * Lists the tool calls a transcript requested and never answered.
 * @param events The session's tool events in order.
 * @returns The unanswered calls.
 */
function unansweredCalls(
  events: readonly { readonly type: string; readonly data: unknown }[],
): readonly Unanswered[] {
  const results = new Set(
    events.flatMap((event) => {
      const parsed = event.type === 'tool.result' ? answered.safeParse(event.data) : undefined;
      return parsed?.success === true ? [parsed.data.callId] : [];
    }),
  );
  return events.flatMap((event) => {
    const parsed = event.type === 'tool.requested' ? requested.safeParse(event.data) : undefined;
    return parsed?.success === true && !results.has(parsed.data.callId) ? [parsed.data] : [];
  });
}

/**
 * Reads the open session of a step, the calls its transcript left unanswered, and whether the runtime may have kept its conversation; a session whose every turn a stop cancelled before the model said anything may have none.
 * @param database The typed database.
 * @param stepId The step.
 * @returns The session to resume, undefined for a first run, or the database failure.
 */
export async function resumedSession(
  database: Database,
  stepId: StepId,
): Promise<Result<Resumed | undefined, DatabaseFailure>> {
  return read(database, async (reader) => {
    const session = await reader
      .selectFrom('sessions')
      .select('id')
      .where('step_id', '=', stepId)
      .where('status', '=', 'open')
      .orderBy('opened_at', 'desc')
      .executeTakeFirst();
    if (session === undefined) return undefined;
    const events = await reader
      .selectFrom('session_events')
      .select(['type', 'data'])
      .where('session_id', '=', session.id)
      .where('type', 'in', ['tool.requested', 'tool.result', 'model.text', 'turn.ended'])
      .orderBy('n')
      .execute();
    return {
      id: sessionIdSchema.parse(session.id),
      unanswered: unansweredCalls(events),
      kept: events.some(
        (event) => event.type !== 'turn.ended' || !cancelledTurn.safeParse(event.data).success,
      ),
    };
  });
}

/**
 * Answers each unanswered call that is not idempotent with the fixed outcome-unknown text; an idempotent one is left for the model to run again.
 * @param target Where the transcript goes.
 * @param unanswered The calls the interrupted turn left unanswered.
 * @returns Nothing, or the database failure.
 */
export async function answerUnknown(
  target: TranscriptTarget,
  unanswered: readonly Unanswered[],
): Promise<Result<void, Problem | DatabaseFailure>> {
  for (const call of unanswered.filter((entry) => !entry.idempotent)) {
    const written = await writeEvent(
      target,
      { type: 'tool.result', callId: call.callId, status: 'outcome_unknown', artifact: null },
      outcomeUnknownText,
    );
    if (!written.ok) return written;
  }
  return ok(undefined);
}
