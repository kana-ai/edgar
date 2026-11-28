import type { OutputOf } from '@edgar/contracts';
import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { read, type Database } from '@edgar/database';
import { sql } from 'kysely';
import { errors } from '../error';
import type { Handler } from '../http/pipeline';
import { decodeSequenced, encodeSequenced, type Sequenced } from './cursor';
import { visibleProjects } from './projects';

/** What the event feed reads from, and the clock it waits on; tests give a fake clock. */
export interface EventsDependencies {
  readonly database: Database;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

type Events = OutputOf<'events'>;

const pollMilliseconds = 1000;

const batch = 500;

const origin: Sequenced = {
  createdAt: new Date(0),
  id: '00000000-0000-0000-0000-000000000000',
  n: 0,
};

/**
 * Resolves after a time, or at once when the signal aborts.
 * @param milliseconds How long to wait.
 * @param signal Ends the wait early.
 * @returns Once the time passed or the signal aborted.
 */
function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Reads the journal's horizon: just before the start of the oldest open transaction of this database, so an event a transaction has not committed yet, which carries its transaction's start time, is never passed over. It runs in its own transaction, before the read of the events.
 * @param database The typed database.
 * @returns The horizon, or the database failure.
 */
async function horizonOf(database: Database) {
  const found = await read(database, (reader) =>
    sql<{ horizon: Date }>`
      SELECT coalesce(min(xact_start), clock_timestamp()) - interval '1 millisecond' AS horizon
      FROM pg_stat_activity
      WHERE datname = current_database() AND backend_type = 'client backend'
        AND xact_start IS NOT NULL AND pid <> pg_backend_pid()`.execute(reader),
  );
  if (!found.ok) return found;
  return ok(found.value.rows[0]?.horizon ?? new Date(0));
}

/** One entry the feed read, from the journal or a transcript: its place, and its run at the run's current version. */
interface Mark {
  readonly run_id: string;
  readonly id: string;
  readonly n: number;
  readonly at: Date;
  readonly event_count: number;
}

/**
 * Orders entries of the journal and the transcripts as one log, by time, then id, then number, as the cursor does.
 * @param left One entry.
 * @param right The other.
 * @returns Below zero when left comes first, above zero when right does.
 */
function byPlace(left: Mark, right: Mark): number {
  const time = left.at.getTime() - right.at.getTime();
  if (time !== 0) return time;
  if (left.id !== right.id) return left.id < right.id ? -1 : 1;
  return left.n - right.n;
}

/**
 * Reads the journal entries after a place and below the horizon, in visible projects only.
 * @param reader The read transaction.
 * @param projects The visible project ids.
 * @param horizon The horizon.
 * @param after The place to read after.
 * @returns The first entries after it.
 */
function journalAfter(
  reader: Database,
  projects: readonly string[],
  horizon: Date,
  after: Sequenced,
): Promise<Mark[]> {
  return reader
    .selectFrom('step_events as event')
    .innerJoin('runs as run', 'run.id', 'event.run_id')
    .select(['event.run_id', 'event.run_id as id', 'event.n', 'event.at', 'run.event_count'])
    .where('run.project_id', 'in', projects)
    .where('event.at', '<', horizon)
    .where((where) =>
      where(
        where.refTuple('event.at', 'event.run_id', 'event.n'),
        '>',
        where.tuple(after.createdAt, after.id, after.n),
      ),
    )
    .orderBy('event.at')
    .orderBy('event.run_id')
    .orderBy('event.n')
    .limit(batch)
    .execute();
}

/**
 * Reads the transcript entries of open sessions after a place and below the horizon, in visible projects only, so a run counts as changed while one long agent step writes its tool calls. It reads through the session's primary key, so it needs no index of its own and adds no write. shortcut: a session's entries written just before it closes are seen only through the journal entry its step writes on closing.
 * @param reader The read transaction.
 * @param projects The visible project ids.
 * @param horizon The horizon.
 * @param after The place to read after.
 * @returns The first entries after it.
 */
function transcriptsAfter(
  reader: Database,
  projects: readonly string[],
  horizon: Date,
  after: Sequenced,
): Promise<Mark[]> {
  return reader
    .selectFrom('session_events as event')
    .innerJoin('sessions as session', 'session.id', 'event.session_id')
    .innerJoin('runs as run', 'run.id', 'session.run_id')
    .select([
      'run.id as run_id',
      'event.session_id as id',
      'event.n',
      'event.at',
      'run.event_count',
    ])
    .where('session.status', '=', 'open')
    .where('run.project_id', 'in', projects)
    .where('event.at', '<', horizon)
    .where((where) =>
      where(
        where.refTuple('event.at', 'event.session_id', 'event.n'),
        '>',
        where.tuple(after.createdAt, after.id, after.n),
      ),
    )
    .orderBy('event.at')
    .orderBy('event.session_id')
    .orderBy('event.n')
    .limit(batch)
    .execute();
}

/**
 * Reads the run invalidations after a place in the journal and the open sessions' transcripts, below the horizon, in visible projects only, one per run at its current version.
 * @param database The typed database.
 * @param projects The visible project ids.
 * @param after The place to read after.
 * @returns The invalidations and the place of the last entry read, or the database failure.
 */
async function changesAfter(
  database: Database,
  projects: readonly string[],
  after: Sequenced,
): Promise<Result<Events, Problem>> {
  const horizon = await horizonOf(database);
  if (!horizon.ok) return horizon;
  const rows = await read(database, async (reader) => {
    if (projects.length === 0) return [];
    const journal = await journalAfter(reader, projects, horizon.value, after);
    const transcripts = await transcriptsAfter(reader, projects, horizon.value, after);
    return [...journal, ...transcripts].toSorted(byPlace).slice(0, batch);
  });
  if (!rows.ok) return rows;
  const last = rows.value.at(-1);
  const versions = new Map(rows.value.map((row) => [row.run_id, row.event_count]));
  return ok({
    cursor: encodeSequenced(
      last === undefined ? after : { createdAt: last.at, id: last.id, n: last.n },
    ),
    events: [...versions].map(([runId, version]) => ({ kind: 'run' as const, runId, version })),
  });
}

/**
 * Reads the place of the newest entry below the horizon, in the journal or an open session's transcript, where a feed with no cursor starts.
 * @param database The typed database.
 * @returns The cursor, or the database failure.
 */
async function headOf(database: Database): Promise<Result<Events, Problem>> {
  const horizon = await horizonOf(database);
  if (!horizon.ok) return horizon;
  const rows = await read(database, (reader) =>
    Promise.all([
      reader
        .selectFrom('step_events')
        .select(['run_id as id', 'n', 'at'])
        .where('at', '<', horizon.value)
        .orderBy('at', 'desc')
        .orderBy('run_id', 'desc')
        .orderBy('n', 'desc')
        .limit(1)
        .executeTakeFirst(),
      reader
        .selectFrom('session_events as event')
        .innerJoin('sessions as session', 'session.id', 'event.session_id')
        .select(['event.session_id as id', 'event.n', 'event.at'])
        .where('session.status', '=', 'open')
        .where('event.at', '<', horizon.value)
        .orderBy('event.at', 'desc')
        .orderBy('event.session_id', 'desc')
        .orderBy('event.n', 'desc')
        .limit(1)
        .executeTakeFirst(),
    ]),
  );
  if (!rows.ok) return rows;
  const marks = rows.value.flatMap((row) =>
    row === undefined ? [] : [{ ...row, run_id: row.id, event_count: 0 }],
  );
  const newest = marks.toSorted(byPlace).at(-1);
  const head = newest === undefined ? origin : { createdAt: newest.at, id: newest.id, n: newest.n };
  return ok({ cursor: encodeSequenced(head), events: [] });
}

/**
 * Builds the long-poll event feed: without a cursor it answers the journal's head at once; with one it answers as soon as a visible run changed after it, in its journal or in an open session's transcript, or with no events once `wait` seconds passed (25 at most), polling the journal each second and holding no connection between polls. shortcut: it polls rather than LISTENs, since the wake channel announces only queued work; share the engine's waker if the poll load grows. shortcut: step_events has no index on `at`, so each poll scans the journal; add one in a migration once it holds millions of rows.
 * @param dependencies The database, and the clock for tests.
 * @returns The handler.
 */
export function createEvents(dependencies: EventsDependencies): Handler<'events'> {
  const { database, now = Date.now, sleep = pause } = dependencies;
  return async (input, context) => {
    if (input.after === undefined) return headOf(database);
    const after = decodeSequenced(input.after);
    if (!after.ok) return err(problem(errors, 'error_cursor_invalid', { cursor: input.after }));
    const visible = await visibleProjects(database, context.scope);
    if (!visible.ok) return visible;
    const projects = [...visible.value.keys()];
    const deadline = now() + input.wait * 1000;
    for (;;) {
      const page = await changesAfter(database, projects, after.value);
      const remaining = deadline - now();
      if (!page.ok || page.value.events.length > 0 || remaining <= 0 || context.signal.aborted)
        return page;
      await sleep(Math.min(pollMilliseconds, remaining), context.signal);
    }
  };
}
