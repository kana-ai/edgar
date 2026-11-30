import type { Scope } from '@edgar/access';
import type { ThreadChannel } from '@edgar/extension-workflows';
import { ProjectName } from '@edgar/configuration';
import type { OutputOf } from '@edgar/contracts';
import {
  err,
  fence,
  microUsd,
  ok,
  problem,
  projectId,
  untrusted,
  type MemberId,
  type MicroUsd,
  type Problem,
  type Result,
} from '@edgar/core';
import {
  parseRow,
  read,
  transaction,
  type Database,
  type DatabaseTransaction,
  type JsonValue,
} from '@edgar/database';
import { createRun, type Workflow } from '@edgar/engine';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import type { Handler, ParsedOf } from '../http/pipeline';
import { decodeCursor, encodeCursor, type Position } from './cursor';
import { runFacts, threadHistory, workspaceFacts } from './facts';
import { liveProjects, visibleProjects, type Visible } from './projects';
import { cents, chatTriggerPrefix, failureText, originKey, startOf } from './format';
import { findRun } from './record';

/**
 * The answer workflow's name, as the comment intake starts it.
 * shortcut: a copy of the engine's own name; import it from @edgar/engine once the comment intake is on main.
 */
const answerWorkflow = 'card.answer';

/** What the chat handlers need: the database, the release a sent message's run names, and the `[limits] chat_answer_usd` cap of one answer, absent for none. */
export interface ChatDependencies {
  readonly database: Database;
  readonly release: string;
  readonly chatAnswerUsd?: number | undefined;
}

/**
 * The card.answer workflow a chat message's run is pinned to, so a worker that runs card.answer claims it.
 * shortcut: the fingerprint is copied from card.answer's step shape, since the API process holds no workflow; read it from cardAnswer of @edgar/extension-workflows once the API process may load it (extensions/workflows/tests/conversation/answer.test.ts guards the copy).
 */
export const answerPin = {
  name: answerWorkflow,
  fingerprint: 'ed13a5eaba51906545babaa4a5218987c6722825a8dab32549eb6b88172d5d3d',
} as const satisfies Pick<Workflow, 'name' | 'fingerprint'>;

/** A chat run has a day to answer. */
const answerSeconds = 86_400;

/**
 * Reads the money cap of one chat answer: `[limits] chat_answer_usd` when the workspace sets it, else none, as a feed's runs have none.
 * @param chatAnswerUsd The cap in dollars, if the workspace sets one.
 * @returns The cap in micro-dollars.
 */
function answerBudget(chatAnswerUsd: number | undefined): MicroUsd {
  return microUsd.parse(
    chatAnswerUsd === undefined ? Number.MAX_SAFE_INTEGER : Math.round(chatAnswerUsd * 1_000_000),
  );
}

/** What the answer step stores of the answerer's reply; only these fields are read, strictly, and whether it read an ask from a chat channel as work; a reply sent back to the answerer stores none yet. */
const Said = z.object({
  said: z
    .strictObject({
      answer: z.string().max(1500),
      sources: z.array(z.string().max(500)).max(50),
      sure: z.boolean(),
      work: z.boolean().optional(),
    })
    .optional(),
});

type ChatRun = OutputOf<'chatMessages'>['run'];
type MessageItem = OutputOf<'chatMessages'>['messages'][number];

/**
 * Names the member a scope speaks for; the local socket is nobody's chat.
 * @param scope Who asks.
 * @returns The member's id, or undefined for the local principal.
 */
function memberOf(scope: Scope): MemberId | undefined {
  return scope.principal.kind === 'member' ? scope.principal.member : undefined;
}

/**
 * Tells whether a member may ask Edgar in a project: Operator or above there.
 * @param scope Who asks.
 * @param slug The project's slug.
 * @returns True for an operator or admin of the project.
 */
function canSend(scope: Scope, slug: string): boolean {
  const name = ProjectName.safeParse(slug);
  const role = name.success ? scope.roleIn(name.data) : 'none';
  return role === 'operator' || role === 'admin';
}

/**
 * Reads the one project a message names as #slug, among the projects its sender may ask in; a hash inside a word, a longer name or two projects name none.
 * @param text The message.
 * @param slugs The projects the sender may ask in.
 * @returns The project, or undefined when the message names none or several.
 */
export function namedProject(text: string, slugs: readonly string[]): string | undefined {
  const tags = [...text.toLowerCase().matchAll(/(?:^|\s)#([a-z0-9][a-z0-9-]*)/g)];
  const named = new Set(tags.flatMap((tag) => tag[1] ?? []).filter((slug) => slugs.includes(slug)));
  return named.size === 1 ? [...named][0] : undefined;
}

/**
 * Reads a cursor a chat page gave.
 * @param cursor The cursor, if any.
 * @returns The place after which the page starts, or error_cursor_invalid.
 */
function afterOf(cursor: string | undefined): Result<Position | undefined, Problem> {
  return cursor === undefined ? ok(undefined) : decodeCursor(cursor);
}

/**
 * Builds the thread list: the member's own threads, newest activity first, each with the run it is about while its project stays visible and its newest message; the cursor is the update time and id of the last thread shown.
 * shortcut: the list is keyed by update time, so a thread a person writes in while paging moves to the top and can show twice; key it by creation time if pages ever grow long.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createChatThreads(
  dependencies: Pick<ChatDependencies, 'database'>,
): Handler<'chatThreads'> {
  const { database } = dependencies;
  return async (input, context) => {
    const after = afterOf(input.cursor);
    if (!after.ok) return after;
    const member = memberOf(context.scope);
    if (member === undefined) return ok({ threads: [], nextCursor: null });
    const visible = await visibleProjects(database, context.scope);
    if (!visible.ok) return visible;
    const rows = await threadRows(database, member, [...visible.value.keys()], {
      after: after.value,
      limit: input.limit,
    });
    if (!rows.ok) return rows;
    const shown = rows.value.slice(0, input.limit);
    const last = shown.at(-1);
    const more = rows.value.length > input.limit && last !== undefined;
    return ok({
      threads: shown.map((row) => ({
        threadId: row.id,
        run: runOf(row, visible.value),
        last: (row.last ?? '').slice(0, 200),
        updatedAt: row.updated_at.toISOString(),
      })),
      nextCursor: more ? encodeCursor({ createdAt: last.updated_at, id: last.id }) : null,
    });
  };
}

/**
 * Reads one page of a member's threads and one row more, with each one's run and newest message; run threads of projects the member no longer sees are left out.
 * @param database The typed database.
 * @param member The member.
 * @param projects The ids of the projects the member sees.
 * @param page The place after the page before, and the page size.
 * @returns The rows, or the database failure.
 */
async function threadRows(
  database: Database,
  member: string,
  projects: readonly string[],
  page: { readonly after: Position | undefined; readonly limit: number },
) {
  const { after } = page;
  return read(database, (reader) =>
    reader
      .selectFrom('chat_threads as thread')
      .leftJoin('runs', 'runs.id', 'thread.run_id')
      .select(['thread.id', 'thread.updated_at', 'runs.id as run_id', 'runs.ticket'])
      .select(sql<string | null>`runs.input #>> '{item,key}'`.as('ticket_key'))
      .select(['runs.title', 'runs.status', 'runs.project_id', 'runs.trigger_key', originKey])
      .select((builder) =>
        builder
          .selectFrom('chat_messages as message')
          .select('message.body')
          .whereRef('message.thread_id', '=', 'thread.id')
          .orderBy('message.created_at', 'desc')
          .orderBy('message.id', 'desc')
          .limit(1)
          .as('last'),
      )
      .where((where) =>
        where.and([
          where('thread.member_id', '=', member),
          projects.length === 0
            ? where('thread.run_id', 'is', null)
            : where.or([
                where('thread.run_id', 'is', null),
                where('runs.project_id', 'in', projects),
              ]),
          ...(after === undefined
            ? []
            : [
                where(
                  where.refTuple('thread.updated_at', 'thread.id'),
                  '<',
                  where.tuple(after.createdAt, after.id),
                ),
              ]),
        ]),
      )
      .orderBy('thread.updated_at', 'desc')
      .orderBy('thread.id', 'desc')
      .limit(page.limit + 1)
      .execute(),
  );
}

/** The run columns a thread row carries, null for the workspace thread; `ticket_key` is the card's short key the run kept, when it kept one, and `origin_key` the trigger key of its ticket's first run when it is a retry. */
interface RunColumns {
  readonly run_id: string | null;
  readonly ticket: string | null;
  readonly ticket_key: string | null;
  readonly trigger_key: string | null;
  readonly origin_key: string | null;
  readonly title: string | null;
  readonly status: NonNullable<ChatRun>['state'] | null;
  readonly project_id: string | null;
}

/**
 * Builds the run a thread is about from its row.
 * @param row The thread's run columns.
 * @param visible The projects the member sees.
 * @returns The run, or null for the workspace thread.
 */
function runOf(row: RunColumns, visible: Visible): ChatRun {
  const project = row.project_id === null ? undefined : visible.get(row.project_id);
  if (row.run_id === null || row.status === null || project === undefined) return null;
  return {
    runId: row.run_id,
    ticket: (row.ticket ?? '').slice(0, 40),
    ...(row.ticket_key === null ? {} : { ticketKey: row.ticket_key.slice(0, 40) }),
    ...startOf(row.trigger_key ?? '', row.origin_key),
    title: (row.title ?? '').slice(0, 200),
    state: row.status,
    project,
  };
}

/**
 * Finds a thread of the asking member, with the run it is about; another member's thread, or a run thread of a project the member no longer sees, is not found.
 * @param database The typed database.
 * @param scope Who asks.
 * @param threadId The thread.
 * @returns The thread's run and the projects the member sees, error_chat_thread_not_found, or the database failure.
 */
async function ownThread(
  database: Database,
  scope: Scope,
  threadId: string,
): Promise<Result<{ readonly run: ChatRun; readonly visible: Visible }, Problem>> {
  const missing = err(problem(errors, 'error_chat_thread_not_found', { thread: threadId }));
  const member = memberOf(scope);
  if (member === undefined) return missing;
  const visible = await visibleProjects(database, scope);
  if (!visible.ok) return visible;
  const row = await read(database, (reader) =>
    reader
      .selectFrom('chat_threads as thread')
      .leftJoin('runs', 'runs.id', 'thread.run_id')
      .select(['runs.id as run_id', 'runs.ticket', 'runs.title', 'runs.status', 'runs.project_id'])
      .select(['runs.trigger_key', originKey])
      .select(sql<string | null>`runs.input #>> '{item,key}'`.as('ticket_key'))
      .where('thread.id', '=', threadId)
      .where('thread.member_id', '=', member)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  if (row.value === undefined) return missing;
  const run = runOf(row.value, visible.value);
  if (row.value.run_id !== null && run === null) return missing;
  return ok({ run, visible: visible.value });
}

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
 * Builds one message from its row: the answer and failure show only while the member still sees the message's project.
 * @param row The row.
 * @param visible The projects the member sees.
 * @param tools The tool calls of each answered run.
 * @returns The message, or the corrupt answer step.
 */
function messageItem(
  row: MessageRow,
  visible: Visible,
  tools: ReadonlyMap<string, readonly ToolCall[]>,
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
    costCents: cents(row.spent_micro_usd ?? 0),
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
    for (const row of shown) {
      const item = messageItem(row, thread.value.visible, tools.value);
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

/** Where a sent message goes: its project, the run it is about with that run's ticket, or null for the workspace thread, and whether it is a workspace question, about no run and naming no project. */
interface Target {
  readonly projectId: string;
  readonly run: { readonly id: string; readonly ticket: string | null } | null;
  readonly workspace: boolean;
}

/**
 * Refuses a sender who is not an operator of the project.
 * @param scope Who sends.
 * @param slug The project.
 * @returns Nothing, or error_chat_send_denied.
 */
function sendable(scope: Scope, slug: string): Result<undefined, Problem> {
  if (canSend(scope, slug)) return ok(undefined);
  const name = ProjectName.safeParse(slug);
  const role = name.success ? scope.roleIn(name.data) : 'none';
  return err(problem(errors, 'error_chat_send_denied', { project: slug, role }));
}

/**
 * Finds the project of the sender's latest run among the projects they may ask in.
 * @param database The typed database.
 * @param scope Who sends.
 * @param visible The projects the sender sees.
 * @param askable The projects the sender may ask in.
 * @returns The project, undefined when they started no run there, or the database failure.
 */
async function latestProject(
  database: Database,
  scope: Scope,
  visible: Visible,
  askable: readonly string[],
): Promise<Result<string | undefined, Problem>> {
  const member = memberOf(scope);
  const ids = [...visible].flatMap(([id, slug]) => (askable.includes(slug) ? [id] : []));
  if (member === undefined || ids.length === 0) return ok(undefined);
  const row = await read(database, (reader) =>
    reader
      .selectFrom('runs')
      .select('project_id')
      .where('requested_by', '=', member)
      .where('project_id', 'in', ids)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst(),
  );
  if (!row.ok) return row;
  return ok(row.value === undefined ? undefined : visible.get(row.value.project_id));
}

/**
 * Picks the project a workspace question is charged to, among the projects that are not archived, since no worker takes a run of an archived one: the one the input names, else the one the text names as #slug, else the project of the sender's latest run they may ask in, else the first project they may ask in by name, else the only one they see. A sender who may ask in no project is refused.
 * @param database The typed database.
 * @param scope Who sends.
 * @param input The message.
 * @returns The project, a refusal, or the database failure.
 */
async function projectOf(
  database: Database,
  scope: Scope,
  input: ParsedOf<'chatSend'>,
): Promise<Result<Target, Problem>> {
  const visible = await liveProjects(database, scope);
  if (!visible.ok) return visible;
  const slugs = [...visible.value.values()];
  const askable = slugs.filter((slug) => canSend(scope, slug)).toSorted();
  const named = input.project ?? namedProject(input.text, askable);
  const latest =
    named === undefined
      ? await latestProject(database, scope, visible.value, askable)
      : ok(undefined);
  if (!latest.ok) return latest;
  const chosen = named ?? latest.value ?? askable[0] ?? (slugs.length === 1 ? slugs[0] : undefined);
  if (chosen === undefined)
    return err(problem(errors, 'error_chat_project_needed', { projects: 'none' }));
  const found = [...visible.value].find(([, slug]) => slug === chosen);
  if (found === undefined)
    return err(problem(errors, 'error_project_not_found', { project: chosen }));
  const allowed = sendable(scope, chosen);
  return allowed.ok
    ? ok({ projectId: found[0], run: null, workspace: named === undefined })
    : allowed;
}

/**
 * Picks where a message goes: the run it names, in that run's project and thread, else a project for the workspace thread.
 * @param database The typed database.
 * @param scope Who sends.
 * @param input The message.
 * @returns The target, a refusal, or the database failure.
 */
async function targetOf(
  database: Database,
  scope: Scope,
  input: ParsedOf<'chatSend'>,
): Promise<Result<Target, Problem>> {
  if (input.runId === undefined) return projectOf(database, scope, input);
  const found = await findRun(database, scope, input.runId);
  if (!found.ok) return found;
  const allowed = sendable(scope, found.value.project);
  if (!allowed.ok) return allowed;
  const { run } = found.value;
  return ok({
    projectId: run.project_id,
    run: { id: run.id, ticket: run.ticket },
    workspace: false,
  });
}

/** What the answerer reads besides the message, from Edgar's records at send time: the facts of the workspace or the run, and the thread so far, empty before its first answer. */
interface Brief {
  readonly facts: string;
  readonly history: string;
}

/** Everything one send writes from: who sends, what, where, what the answerer reads with it, its money cap, the release, and the chat channel an ask was heard on, if it was. */
interface Sending {
  readonly member: MemberId;
  readonly email: string;
  readonly input: ParsedOf<'chatSend'>;
  readonly channel: ThreadChannel | undefined;
  readonly target: Target;
  readonly brief: Brief;
  readonly budget: MicroUsd;
  readonly release: string;
}

/**
 * Reads what the answerer gets with a message: the facts of the run it is about, else of the projects the sender sees, and the thread so far.
 * @param database The typed database.
 * @param scope Who sends.
 * @param member The sender.
 * @param target Where the message goes.
 * @returns The brief, or the database failure.
 */
async function briefOf(
  database: Database,
  scope: Scope,
  member: MemberId,
  target: Target,
): Promise<Result<Brief, Problem>> {
  const visible = await visibleProjects(database, scope);
  if (!visible.ok) return visible;
  const runId = target.run?.id ?? null;
  const facts =
    runId === null
      ? await workspaceFacts(database, visible.value, new Date())
      : await runFacts(database, runId);
  if (!facts.ok) return facts;
  const history = await threadHistory(database, { member, runId }, visible.value);
  return history.ok ? ok({ facts: facts.value, history: history.value }) : history;
}

/**
 * The input of a chat message's card.answer run (D117): the message as a comment from source ui, its text fenced as untrusted, the run it is about, its in-app thread as the item, the facts and thread so far the answerer reads, whether it is a workspace question, and the chat channel an ask was heard on.
 * @param sending The send.
 * @param threadId The thread it went to.
 * @returns The run input.
 */
function answerInput(sending: Sending, threadId: string): JsonValue {
  const { messageId, text } = sending.input;
  return {
    trust: 'team',
    commentId: `ui:${messageId}`,
    author: { id: sending.member, email: sending.email },
    body: fence(untrusted(text), `chat message ${messageId}`),
    ...(sending.target.run === null ? {} : { runId: sending.target.run.id }),
    source: 'ui',
    item: { mount: 'ui', upstreamId: threadId, url: `/chat?thread=${threadId}` },
    facts: sending.brief.facts,
    ...(sending.brief.history === '' ? {} : { history: sending.brief.history }),
    workspace: sending.target.workspace,
    ...(sending.channel === undefined ? {} : { channel: sending.channel }),
  };
}

/**
 * Writes one send in one transaction: a message id already taken answers its first send again for its sender and is refused for anyone else; otherwise the thread is made or moved to the top, one card.answer run starts once per message id, and the message is kept with that run.
 * @param open The transaction.
 * @param sending The send.
 * @returns Where the message went and its run, or error_chat_message_taken.
 */
async function sendIn(
  open: DatabaseTransaction,
  sending: Sending,
): Promise<Result<OutputOf<'chatSend'>, Problem>> {
  const { member, input, target } = sending;
  const { messageId } = input;
  const taken = await open
    .selectFrom('chat_messages')
    .select(['thread_id', 'member_id', 'answer_run_id'])
    .where('id', '=', messageId)
    .executeTakeFirst();
  if (taken !== undefined)
    return taken.member_id === member && taken.answer_run_id !== null
      ? ok({ threadId: taken.thread_id, messageId, runId: taken.answer_run_id, started: false })
      : err(problem(errors, 'error_chat_message_taken', { message: messageId }));
  const thread = await open
    .insertInto('chat_threads')
    .values({ member_id: member, run_id: target.run?.id ?? null })
    .onConflict((conflict) =>
      conflict.constraint('chat_threads_member_run_key').doUpdateSet({ updated_at: sql`now()` }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  const created = await createRun(open, {
    projectId: projectId.parse(target.projectId),
    workflow: answerPin,
    release: sending.release,
    triggerKey: `${chatTriggerPrefix}${messageId}`,
    title: `Chat: ${input.text.split('\n', 1)[0] ?? ''}`.slice(0, 120),
    ticket: target.run?.ticket ?? null,
    requestedBy: member,
    budget: sending.budget,
    deadline: new Date(Date.now() + answerSeconds * 1000),
    settings: { mode: 'feeder_team', thread: thread.id },
    input: answerInput(sending, thread.id),
    actor: { kind: 'member', id: member },
  });
  await open
    .insertInto('chat_messages')
    .values({
      id: messageId,
      thread_id: thread.id,
      member_id: member,
      project_id: target.projectId,
      body: input.text,
      answer_run_id: created.runId,
    })
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute();
  return ok({ threadId: thread.id, messageId, runId: created.runId, started: created.created });
}

/**
 * Builds the send handler: a signed-in operator asks Edgar in Chat, which starts one read-only card.answer run per message id, carrying the facts Edgar's records hold and the thread so far; the answer shows on the message once the run's answer step stored it. A viewer reads Chat and cannot send.
 * @param dependencies The database, the release and the cap of one answer.
 * @returns The handler.
 */
export function createChatSend(dependencies: ChatDependencies): Handler<'chatSend'> {
  const ask = createChatAsk(dependencies);
  return async (input, context) => ask(context.scope, input, undefined);
}

/** Sends a chat message as a member, from the web app or from a chat channel an ask was heard on. */
export type ChatAsk = (
  scope: Scope,
  input: ParsedOf<'chatSend'>,
  channel: ThreadChannel | undefined,
) => Promise<Result<OutputOf<'chatSend'>, Problem>>;

/**
 * Builds the send of a chat message as a member, which the web app's send and an ask heard on a chat channel share; the ask's run carries the channel, so its answer goes back there.
 * @param dependencies The database, the release and the cap of one answer.
 * @returns The send.
 */
export function createChatAsk(dependencies: ChatDependencies): ChatAsk {
  const { database, release } = dependencies;
  const budget = answerBudget(dependencies.chatAnswerUsd);
  return async (scope, input, channel) => {
    const member = memberOf(scope);
    if (member === undefined) return err(problem(errors, 'error_chat_member_only'));
    const target = await targetOf(database, scope, input);
    if (!target.ok) return target;
    const brief = await briefOf(database, scope, member, target.value);
    if (!brief.ok) return brief;
    const { email } = scope;
    const sending = {
      member,
      email,
      input,
      channel,
      target: target.value,
      brief: brief.value,
      budget,
      release,
    };
    return transaction(database, async (open) => sendIn(open, sending));
  };
}
