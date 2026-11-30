import type { Scope } from '@edgar/access';
import type { OutputOf } from '@edgar/contracts';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { sql } from 'kysely';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { decodeCursor, encodeCursor, type Position } from './cursor';
import { visibleProjects, type Visible } from './projects';
import { originKey, startOf } from './format';
import { memberOf } from './access';
import type { ChatDependencies } from './chat';

type ChatRun = OutputOf<'chatMessages'>['run'];

/**
 * Reads a cursor a chat page gave.
 * @param cursor The cursor, if any.
 * @returns The place after which the page starts, or error_cursor_invalid.
 */
export function afterOf(cursor: string | undefined): Result<Position | undefined, Problem> {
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
export async function ownThread(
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
