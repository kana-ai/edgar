import type { OutputOf } from '@edgar/contracts';
import { ok, type Problem, type Result } from '@edgar/core';
import { read, type Database, type JsonValue } from '@edgar/database';
import { z } from 'zod';
import type { Handler } from '../http/pipeline';
import { decodeSequenced, encodeSequenced, type Sequenced } from './cursor';
import { readRunFile, shown, type RunFiles } from './folder';
import { findRun } from './record';

type Turn = OutputOf<'runsTranscript'>['turns'][number];

/** One transcript event a turn is built from, a `model.text` or a `tool.result`, with its session's facts. */
interface TurnRow {
  readonly session_id: string;
  readonly n: number;
  readonly type: string;
  readonly data: JsonValue;
  readonly at: Date;
  readonly opened_at: Date;
  readonly runtime: string;
  readonly agent: string | null;
  readonly step: string;
}

const ModelText = z.object({ text: z.string() });

const ToolResult = z.object({
  callId: z.string(),
  status: z.enum(['ok', 'error', 'outcome_unknown']).optional(),
  output: z.string().nullable().optional(),
  path: z.string().optional(),
});

const ToolCall = z.object({
  callId: z.string(),
  tool: z.string().optional(),
  summary: z.string().optional(),
});

/** What a tool result is told about its call: the tool asked for, the summary of its input, and when the call was last admitted. */
interface Call {
  readonly tool: string | undefined;
  readonly summary: string | undefined;
  readonly startedAt: Date;
}

const pageSize = 50;

const textLimit = 20_000;

const spillReadLimit = 4 * textLimit;

const unavailable = '[output unavailable]';

/**
 * Reads one page of a run's model and tool events, oldest first, after a place.
 * @param database The typed database.
 * @param runId The run.
 * @param after The last event of the page before, or undefined for the first page.
 * @returns The events, one more than a page when a next page exists.
 */
async function rowsAfter(database: Database, runId: string, after: Sequenced | undefined) {
  return read(database, (reader) =>
    reader
      .selectFrom('session_events as event')
      .innerJoin('sessions as session', 'session.id', 'event.session_id')
      .innerJoin('steps as step', 'step.id', 'session.step_id')
      .leftJoin('agents as agent', 'agent.id', 'session.agent_id')
      .select([
        'event.session_id',
        'event.n',
        'event.type',
        'event.data',
        'event.at',
        'session.opened_at',
        'session.runtime',
        'agent.name as agent',
        'step.name as step',
      ])
      .where('session.run_id', '=', runId)
      .where('event.type', 'in', ['model.text', 'tool.result'])
      .where((where) =>
        after === undefined
          ? where.and([])
          : where(
              where.refTuple('session.opened_at', 'event.session_id', 'event.n'),
              '>',
              where.tuple(after.createdAt, after.id, after.n),
            ),
      )
      .orderBy('session.opened_at')
      .orderBy('event.session_id')
      .orderBy('event.n')
      .limit(pageSize + 1)
      .execute(),
  );
}

/**
 * Reads the tool each call of some sessions asked for, the summary of its input, and when it was requested or, later, decided.
 * @param database The typed database.
 * @param sessions The sessions.
 * @returns The calls by session and call id, or the database failure.
 */
async function toolsOf(database: Database, sessions: readonly string[]) {
  const rows = await read(database, (reader) =>
    sessions.length === 0
      ? Promise.resolve([])
      : reader
          .selectFrom('session_events')
          .select(['session_id', 'data', 'at'])
          .where('session_id', 'in', sessions)
          .where('type', 'in', ['tool.requested', 'tool.decided'])
          .execute(),
  );
  if (!rows.ok) return rows;
  const calls = new Map<string, Call>();
  for (const row of rows.value) {
    const parsed = ToolCall.safeParse(row.data);
    if (!parsed.success) continue;
    const key = `${row.session_id}:${parsed.data.callId}`;
    const seen = calls.get(key);
    calls.set(key, {
      tool: parsed.data.tool ?? seen?.tool,
      summary: parsed.data.summary ?? seen?.summary,
      startedAt: seen !== undefined && seen.startedAt > row.at ? seen.startedAt : row.at,
    });
  }
  return ok(calls);
}

/**
 * Reads a tool's output: kept inline, or spilled to a file in the run folder that must stay inside it.
 * @param files Where the run files live.
 * @param runId The run.
 * @param result The tool result's data.
 * @returns The output and whether it was cut; a missing, unreadable or outside file shows as unavailable.
 */
async function outputOf(
  files: RunFiles,
  runId: string,
  result: z.output<typeof ToolResult>,
): Promise<{ readonly text: string; readonly truncated: boolean }> {
  if (result.path === undefined) return shown(result.output ?? '', textLimit);
  const file = await readRunFile(files, runId, result.path, spillReadLimit);
  if (!file.ok || file.value === undefined) return { text: unavailable, truncated: false };
  const kept = shown(file.value.text, textLimit);
  return { text: kept.text, truncated: kept.truncated || file.value.truncated };
}

/**
 * Builds one turn from a transcript event, with key shapes redacted and the text cut to the route's limit.
 * @param row The event and its session's facts.
 * @param files Where the run files live.
 * @param runId The run.
 * @param calls The calls by session and call id.
 * @returns The turn; a tool turn says how its call ended, how long it ran and what it worked on.
 */
async function turnOf(
  row: TurnRow,
  files: RunFiles,
  runId: string,
  calls: ReadonlyMap<string, Call>,
): Promise<Turn> {
  const base = {
    id: `${row.session_id}:${row.n}`,
    stage: row.step.slice(0, 120),
    at: row.at.toISOString(),
  };
  if (row.type === 'model.text') {
    const text = shown(ModelText.safeParse(row.data).data?.text ?? '', textLimit);
    return { ...base, kind: 'model', who: (row.agent ?? row.runtime).slice(0, 120), ...text };
  }
  const result = ToolResult.safeParse(row.data);
  if (!result.success) return { ...base, kind: 'tool', who: 'tool', text: '', truncated: false };
  const call = calls.get(`${row.session_id}:${result.data.callId}`);
  const output = await outputOf(files, runId, result.data);
  return {
    ...base,
    kind: 'tool',
    who: (call?.tool ?? 'tool').slice(0, 120),
    ...output,
    ...(result.data.status === undefined ? {} : { outcome: result.data.status }),
    ...(call?.summary === undefined ? {} : { summary: call.summary.slice(0, 120) }),
    ...(call === undefined
      ? {}
      : { durationMs: Math.max(0, row.at.getTime() - call.startedAt.getTime()) }),
  };
}

/**
 * Builds a page of turns and the cursor of the next page.
 * @param database The typed database.
 * @param files Where the run files live.
 * @param runId The run.
 * @param after The last event of the page before.
 * @returns The page, or the database failure.
 */
async function pageOf(
  database: Database,
  files: RunFiles,
  runId: string,
  after: Sequenced | undefined,
): Promise<Result<OutputOf<'runsTranscript'>, Problem>> {
  const rows = await rowsAfter(database, runId, after);
  if (!rows.ok) return rows;
  const shownRows = rows.value.slice(0, pageSize);
  const tools = await toolsOf(database, [...new Set(shownRows.map((row) => row.session_id))]);
  if (!tools.ok) return tools;
  const turns: Turn[] = [];
  for (const row of shownRows) turns.push(await turnOf(row, files, runId, tools.value));
  const last = shownRows.at(-1);
  const more = rows.value.length > pageSize && last !== undefined;
  return ok({
    turns,
    nextCursor: more
      ? encodeSequenced({ createdAt: last.opened_at, id: last.session_id, n: last.n })
      : null,
  });
}

/**
 * Builds the handler that reads a run's model and tool turns, oldest first, 50 a page; the transcript was redacted when written, and key shapes are redacted again here.
 * @param dependencies The database and where the run files live.
 * @returns The handler.
 */
export function createRunsTranscript(
  dependencies: RunFiles & { readonly database: Database },
): Handler<'runsTranscript'> {
  const { database } = dependencies;
  return async (input, context) => {
    const after = input.cursor === undefined ? ok(undefined) : decodeSequenced(input.cursor);
    if (!after.ok) return after;
    const found = await findRun(database, context.scope, input.runId);
    if (!found.ok) return found;
    return pageOf(database, dependencies, input.runId, after.value);
  };
}
