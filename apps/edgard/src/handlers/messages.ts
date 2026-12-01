import type { OutputOf } from '@edgar/contracts';
import { ok, type Problem, type Result } from '@edgar/core';
import { parseRow, read, type Database } from '@edgar/database';
import { z } from 'zod';
import type { Handler } from '../http/pipeline';
import { encodeCursor, type Position } from './cursor';
import { seesCosts, type Visible } from './projects';
import { cents, failureText } from './format';
import type { ChatDependencies } from './chat';
import { afterOf, ownThread } from './threads';

/** What the answer step stores of the answerer's reply; only these fields are read, strictly, and whether it read an ask from a chat channel as work; a reply sent back to the answerer stores none yet. */
const Said = z.object({
  said: z
    .strictObject({
      answer: z.string().max(3000),
      sources: z.array(z.string().max(500)).max(50),
      sure: z.boolean(),
      work: z.boolean().optional(),
    })
    .optional(),
});

type MessageItem = OutputOf<'chatMessages'>['messages'][number];

/**
 * Reads one page of a thread's messages, newest first, and one row more: who sent each, its project, the run that answers it with when it started, and the answer step's output and finish time once it succeeded.
 * @param database The typed database.
 * @param threadId The thread.
 * @param page The place after the page before, and the page size.
 * @returns The rows, or the database failure.
 */
async function messageRows(
  database: Database,
  threadId: string,
  page: { readonly after: Position | undefined; readonly limit: number },
) {
  const { after } = page;
  return read(database, (reader) =>
    reader
      .selectFrom('chat_messages as message')
      .innerJoin('projects', 'projects.id', 'message.project_id')
      .innerJoin('members', 'members.id', 'message.member_id')
      .leftJoin('runs', 'runs.id', 'message.answer_run_id')
      .select(['message.id', 'message.body', 'message.created_at', 'message.project_id'])
      .select(['projects.slug', 'members.display_name', 'members.email'])
      .leftJoinLateral(
        (builder) =>
          builder
            .selectFrom('steps')
            .select(['steps.output', 'steps.finished_at'])
            .whereRef('steps.run_id', '=', 'runs.id')
            .where('steps.name', '=', 'answered')
            .where('steps.status', '=', 'succeeded')
            .orderBy('steps.seq', 'desc')
            .limit(1)
            .as('answered'),
        (join) => join.onTrue(),
      )
      .select(['runs.id as run_id', 'runs.status', 'runs.spent_micro_usd', 'runs.failure'])
      .select(['runs.started_at', 'answered.output as said', 'answered.finished_at as said_at'])
      .where((where) =>
        where.and([
          where('message.thread_id', '=', threadId),
          ...(after === undefined
            ? []
            : [
                where(
                  where.refTuple('message.created_at', 'message.id'),
                  '<',
                  where.tuple(after.createdAt, after.id),
                ),
              ]),
        ]),
      )
      .orderBy('message.created_at', 'desc')
      .orderBy('message.id', 'desc')
      .limit(page.limit + 1)
      .execute(),
  );
}

/** One message row as `messageRows` reads it. */
type MessageRow =
  Awaited<ReturnType<typeof messageRows>> extends Result<infer Rows, unknown>
    ? Rows extends readonly (infer Row)[]
      ? Row
      : never
    : never;

/** What a transcript tool event says of its call; a request names the tool and its summary, a result how it ended. */
const ToolEvent = z.object({
  callId: z.string(),
  tool: z.string().optional(),
  summary: z.string().optional(),
  status: z.enum(['ok', 'error', 'outcome_unknown']).optional(),
});

type ToolCall = NonNullable<MessageItem['answer']>['tools'][number];

/** One call as the events fold it: the run it belongs to, when it was last admitted, and what shows of it. */
interface Folded {
  readonly runId: string;
  readonly startedAt: Date;
  readonly call: ToolCall;
}

/**
 * Reads the tool events of some runs' sessions, oldest first.
 * @param database The typed database.
 * @param runs The runs.
 * @returns The events, or the database failure.
 */
async function toolEvents(database: Database, runs: readonly string[]) {
  return read(database, (reader) =>
    runs.length === 0
      ? Promise.resolve([])
      : reader
          .selectFrom('session_events as event')
          .innerJoin('sessions as session', 'session.id', 'event.session_id')
          .select(['session.run_id', 'event.session_id', 'event.type', 'event.data', 'event.at'])
          .where('session.run_id', 'in', runs)
          .where('event.type', 'in', ['tool.requested', 'tool.decided', 'tool.result'])
          .orderBy('session.opened_at')
          .orderBy('event.session_id')
          .orderBy('event.n')
          .execute(),
  );
}

/**
 * Folds one tool event into its call: a request or decision names the tool and moves the start to the latest admission, and a result says how the call ended and how long it ran since then.
 * @param seen The call so far, if an earlier event named it.
 * @param row The event.
 * @param event The event's parsed data.
 * @returns The call.
 */
function foldTool(
  seen: Folded | undefined,
  row: { readonly run_id: string; readonly type: string; readonly at: Date },
  event: z.infer<typeof ToolEvent>,
): Folded {
  const call = seen?.call ?? { tool: 'tool', summary: null, outcome: null, durationMs: null };
  const startedAt = seen?.startedAt ?? row.at;
  if (row.type === 'tool.result')
    return {
      runId: row.run_id,
      startedAt,
      call: {
        ...call,
        outcome: event.status ?? null,
        durationMs: Math.max(0, row.at.getTime() - startedAt.getTime()),
      },
    };
  return {
    runId: row.run_id,
    startedAt: seen !== undefined && seen.startedAt > row.at ? seen.startedAt : row.at,
    call: {
      ...call,
      tool: (event.tool ?? call.tool).slice(0, 120),
      summary: event.summary?.slice(0, 120) ?? call.summary,
    },
  };
}

/**
 * Reads the tool calls each answered run made, in the order they were asked for, from its sessions' redacted transcripts; an event that does not parse is left out.
 * @param database The typed database.
 * @param runs The answered runs.
 * @returns The calls by run, at most 200 each, or the database failure.
 */
async function toolCalls(
  database: Database,
  runs: readonly string[],
): Promise<Result<ReadonlyMap<string, readonly ToolCall[]>, Problem>> {
  const rows = await toolEvents(database, runs);
  if (!rows.ok) return rows;
  const calls = new Map<string, Folded>();
  for (const row of rows.value) {
    const event = ToolEvent.safeParse(row.data);
    if (!event.success) continue;
    const key = `${row.session_id}:${event.data.callId}`;
    calls.set(key, foldTool(calls.get(key), row, event.data));
  }
  const byRun = new Map<string, ToolCall[]>();
  for (const { runId, call } of calls.values()) {
    const list = byRun.get(runId) ?? [];
    if (list.length < 200) list.push(call);
    byRun.set(runId, list);
  }
  return ok(byRun);
}

/**
 * Says how long a run worked until it answered: from its start, or from the message when it never recorded one, to the answer step's finish.
 * @param row The row.
 * @returns The milliseconds, or null when the answer step has no finish time.
 */
function tookOf(row: MessageRow): number | null {
  if (row.said_at === null) return null;
  const from = row.started_at ?? row.created_at;
  return Math.max(0, row.said_at.getTime() - from.getTime());
}

/**
 * Builds one message from its row: the answer and failure show only while the member still sees the message's project, and the cost only to a member who may see costs.
 * @param row The row.
 * @param visible The projects the member sees.
 * @param tools The tool calls of each answered run.
 * @param costs Whether the member may see costs.
 * @returns The message, or the corrupt answer step.
 */
function messageItem(
  row: MessageRow,
  visible: Visible,
  tools: ReadonlyMap<string, readonly ToolCall[]>,
  costs: boolean,
): Result<MessageItem, Problem> {
  const seen = visible.has(row.project_id);
  const said =
    row.said === null || !seen ? ok(null) : parseRow(Said, 'steps', row.run_id ?? row.id, row.said);
  if (!said.ok) return said;
  const reply = said.value?.said;
  return ok({
    messageId: row.id,
    who: (row.display_name || row.email).slice(0, 120),
    text: row.body,
    project: row.slug,
    createdAt: row.created_at.toISOString(),
    runId: row.run_id,
    state: row.status,
    answer:
      reply === undefined
        ? null
        : {
            text: reply.answer,
            sources: reply.sources,
            sure: reply.sure,
            tookMs: tookOf(row),
            tools: [...((row.run_id === null ? undefined : tools.get(row.run_id)) ?? [])],
          },
    failure: seen ? (failureText(row.failure)?.slice(0, 2000) ?? null) : null,
    costCents: costs ? cents(row.spent_micro_usd ?? 0) : null,
  });
}

/**
 * Builds the message page of one thread: newest message last, with each one's run state and, once its run succeeded, the answer the answer step stored with how long the run worked and the tool calls it made; the cursor reads the older page before it.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createChatMessages(
  dependencies: Pick<ChatDependencies, 'database'>,
): Handler<'chatMessages'> {
  const { database } = dependencies;
  return async (input, context) => {
    const after = afterOf(input.cursor);
    if (!after.ok) return after;
    const thread = await ownThread(database, context.scope, input.threadId);
    if (!thread.ok) return thread;
    const rows = await messageRows(database, input.threadId, {
      after: after.value,
      limit: input.limit,
    });
    if (!rows.ok) return rows;
    const shown = rows.value.slice(0, input.limit);
    const answered = shown.flatMap((row) =>
      row.said !== null && row.run_id !== null && thread.value.visible.has(row.project_id)
        ? [row.run_id]
        : [],
    );
    const tools = await toolCalls(database, answered);
    if (!tools.ok) return tools;
    const items: MessageItem[] = [];
    const costs = seesCosts(context.scope);
    for (const row of shown) {
      const item = messageItem(row, thread.value.visible, tools.value, costs);
      if (!item.ok) return item;
      items.unshift(item.value);
    }
    const oldest = shown.at(-1);
    const more = rows.value.length > input.limit && oldest !== undefined;
    return ok({
      threadId: input.threadId,
      run: thread.value.run,
      messages: items,
      nextCursor: more ? encodeCursor({ createdAt: oldest.created_at, id: oldest.id }) : null,
    });
  };
}
