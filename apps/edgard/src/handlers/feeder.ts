import { declinedRun, type OutputOf, type RunOutcome, type RunState } from '@edgar/contracts';
import { err, ok, problem } from '@edgar/core';
import { read, type Database, type JsonValue } from '@edgar/database';
import { pullSignal } from '@edgar/engine';
import { sql } from 'kysely';
import { errors } from '../error';
import type { Handler, HandlerContext } from '../http/pipeline';
import { decodeCursor, encodeCursor, type Position } from './cursor';
import { failureCodeOf } from './format';
import { canSee } from './projects';

/** What the feeder handlers need: the database. */
export interface FeederDependencies {
  readonly database: Database;
}

/** The most characters of an item's text a page carries. */
const bodyLimit = 4000;

/** One project a mount feeds, as the database sums it up. */
interface ProjectRow {
  readonly project: string;
  readonly feeds: string[];
  readonly paused: boolean;
  readonly by: string | null;
  readonly at: Date | null;
  readonly reason: string | null;
  readonly read_at: Date | null;
  readonly failures: number;
  readonly code: string | null;
  readonly came: number;
  readonly started: number;
  readonly declined: number;
  readonly waiting: number;
}

/**
 * Sums up the feeders of one mount in each live project: who paused the latest of them, when and why, when they last read, their failures, and what came in over the last 7 days.
 * @param reader The typed database.
 * @param mount The mount.
 * @returns One row per project, by slug.
 */
async function projectRows(reader: Database, mount: string): Promise<readonly ProjectRow[]> {
  const rows = await sql<ProjectRow>`
    SELECT p.slug AS project,
      array_agg(f.name ORDER BY f.name) AS feeds,
      bool_or(f.status = 'paused') AS paused,
      (array_agg(coalesce(m.display_name, m.email) ORDER BY f.paused_at DESC NULLS LAST))[1] AS by,
      max(f.paused_at) AS at,
      (array_agg(f.pause_reason ORDER BY f.paused_at DESC NULLS LAST))[1] AS reason,
      max(c.advanced_at) AS read_at,
      max(c.failures)::int AS failures,
      (array_agg(c.last_failure->>'code' ORDER BY c.failures DESC))[1] AS code,
      coalesce(sum(w.came), 0)::int AS came,
      coalesce(sum(w.started), 0)::int AS started,
      coalesce(sum(w.declined), 0)::int AS declined,
      coalesce(sum(w.waiting), 0)::int AS waiting
    FROM feeds f
    JOIN projects p ON p.id = f.project_id
    JOIN cursors c ON c.feed_id = f.id
    LEFT JOIN members m ON m.id = f.paused_by
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS came,
        count(r.id)::int AS started,
        count(*) FILTER (WHERE r.status = 'cancelled'
          AND r.failure->>'code' IN ('error_flow_declined', 'error_flow_read_only'))::int AS declined,
        count(*) FILTER (WHERE i.run_id IS NULL AND coalesce(i.state, 'open') = 'open')::int AS waiting
      FROM feed_items i LEFT JOIN runs r ON r.id = i.run_id
      WHERE i.feed_id = f.id AND i.received_at > now() - interval '7 days'
    ) w
    WHERE f.extension = ${mount} AND f.archived_at IS NULL AND p.archived_at IS NULL
    GROUP BY p.slug
    ORDER BY p.slug`.execute(reader);
  return rows.rows;
}

/**
 * Shapes one project a mount feeds for the API.
 * @param row The project's row.
 * @returns The route's project.
 */
function projectOf(row: ProjectRow): OutputOf<'feeder'>['projects'][number] {
  return {
    project: row.project,
    feeds: row.feeds,
    status: row.paused ? 'paused' : 'active',
    paused:
      row.paused && row.at !== null
        ? { by: row.by, at: row.at.toISOString(), reason: row.reason }
        : null,
    readAt: row.read_at?.toISOString() ?? null,
    failures: row.failures,
    lastFailure: row.code,
    week: { came: row.came, started: row.started, declined: row.declined, waiting: row.waiting },
  };
}

/**
 * Builds the handler that reads one feeder mount for Integrations: each project it feeds that the caller may see, whether it is polled, who paused it, when and why, and how its last 7 days went.
 * @param dependencies The database.
 * @returns The handler, which answers error_feeder_not_found for a mount no project the caller sees has a feeder on.
 */
function createFeeder(dependencies: FeederDependencies): Handler<'feeder'> {
  return async (input, context) => {
    const found = await read(dependencies.database, (reader) => projectRows(reader, input.mountId));
    if (!found.ok) return found;
    const projects = found.value.filter((row) => canSee(context.scope, row.project)).map(projectOf);
    if (projects.length === 0)
      return err(problem(errors, 'error_feeder_not_found', { mount: input.mountId }));
    return ok({ mount: input.mountId, projects });
  };
}

/** One item a feeder brought in, with its project, its feeder and its run's facts. */
interface ItemRow {
  readonly id: string;
  readonly project: string;
  readonly feed: string;
  readonly title: string;
  readonly body: string;
  readonly received_at: Date;
  readonly state: 'open' | 'closed' | 'merged' | null;
  readonly run_id: string | null;
  readonly status: RunState | null;
  readonly failure: JsonValue | null;
  readonly wait_signal: string | null;
}

/** Which items a page reads: the mount, the projects the caller may see among those asked for, where the page starts, and how many rows to read. */
interface ItemPage {
  readonly mount: string;
  readonly projects: readonly string[];
  readonly after: Position | undefined;
  readonly limit: number;
}

/**
 * Reads one page of a mount's items, newest first, and how many items the projects hold in all.
 * @param reader The typed database.
 * @param page The mount, the projects, where the page starts and how many rows.
 * @returns The rows and the count.
 */
async function itemRows(
  reader: Database,
  page: ItemPage,
): Promise<{ readonly rows: readonly ItemRow[]; readonly count: number }> {
  const query = reader
    .selectFrom('feed_items as i')
    .innerJoin('feeds as f', 'f.id', 'i.feed_id')
    .innerJoin('projects as p', 'p.id', 'f.project_id')
    .leftJoin('runs as r', 'r.id', 'i.run_id')
    .where('f.extension', '=', page.mount)
    .where('f.archived_at', 'is', null)
    .where('p.archived_at', 'is', null)
    .where('p.slug', 'in', page.projects);
  const { after } = page;
  const [rows, total] = await Promise.all([
    (after === undefined
      ? query
      : query.where(sql<boolean>`(i.received_at, i.id) < (${after.createdAt}, ${after.id})`)
    )
      .select([
        'i.id',
        'p.slug as project',
        'f.name as feed',
        'i.title',
        sql<string>`left(i.body, ${bodyLimit})`.as('body'),
        'i.received_at',
        'i.state',
        'r.id as run_id',
        'r.status',
        'r.failure',
        'r.wait_signal',
      ])
      .orderBy('i.received_at', 'desc')
      .orderBy('i.id', 'desc')
      .limit(page.limit)
      .execute(),
    query.select(sql<number>`count(*)::int`.as('n')).executeTakeFirstOrThrow(),
  ]);
  return { rows, count: total.n };
}

/**
 * Lists the projects with a feeder on a mount that the caller may see, kept to the one asked for.
 * @param reader The typed database.
 * @param mount The mount.
 * @param context Who asks.
 * @param asked The project asked for, if any.
 * @returns The slugs.
 */
async function visibleProjects(
  reader: Database,
  mount: string,
  context: HandlerContext,
  asked: string | undefined,
): Promise<readonly string[]> {
  const rows = await reader
    .selectFrom('feeds as f')
    .innerJoin('projects as p', 'p.id', 'f.project_id')
    .select('p.slug')
    .distinct()
    .where('f.extension', '=', mount)
    .where('f.archived_at', 'is', null)
    .where('p.archived_at', 'is', null)
    .execute();
  return rows
    .map((row) => row.slug)
    .filter((slug) => canSee(context.scope, slug) && (asked === undefined || slug === asked));
}

/**
 * Says what an item's run came to when its state does not say it all: a card EDGAR declined, or a pull request that waits on a person.
 * @param row The item's row with its run's state, failure and signal.
 * @param status The run's state.
 * @returns The outcome, or null.
 */
function itemOutcome(row: ItemRow, status: RunState): RunOutcome | null {
  if (declinedRun(status, failureCodeOf(row.failure).failureCode)) return 'declined';
  return status === 'waiting' && row.wait_signal === pullSignal ? 'review' : null;
}

/**
 * Shapes one item for the API.
 * @param row The item's row.
 * @returns The route's item.
 */
function itemOf(row: ItemRow): OutputOf<'feederItems'>['items'][number] {
  return {
    id: row.id,
    project: row.project,
    feed: row.feed,
    title: row.title.slice(0, 300),
    body: row.body,
    receivedAt: row.received_at.toISOString(),
    state: row.state,
    run:
      row.run_id === null || row.status === null
        ? null
        : { runId: row.run_id, state: row.status, outcome: itemOutcome(row, row.status) },
  };
}

/**
 * Builds the handler that lists what a feeder mount brought in, newest first, in the projects the caller may see, kept to one when named; a page one item longer than asked tells whether another follows.
 * @param dependencies The database.
 * @returns The handler.
 */
function createFeederItems(dependencies: FeederDependencies): Handler<'feederItems'> {
  return async (input, context) => {
    const position = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
    if (position !== undefined && !position.ok) return position;
    const loaded = await read(dependencies.database, async (reader) => {
      const projects = await visibleProjects(reader, input.mountId, context, input.project);
      if (projects.length === 0) return { rows: [], count: 0 };
      return itemRows(reader, {
        mount: input.mountId,
        projects,
        after: position?.value,
        limit: input.limit + 1,
      });
    });
    if (!loaded.ok) return loaded;
    const shown = loaded.value.rows.slice(0, input.limit);
    const last = shown.at(-1);
    const more = loaded.value.rows.length > input.limit && last !== undefined;
    return ok({
      items: shown.map(itemOf),
      count: loaded.value.count,
      nextCursor: more ? encodeCursor({ createdAt: last.received_at, id: last.id }) : null,
    });
  };
}

/**
 * Builds the handlers that read a feeder mount and what it brought in.
 * @param dependencies The database.
 * @returns The two handlers.
 */
export function feederHandlers(dependencies: FeederDependencies): {
  readonly feeder: Handler<'feeder'>;
  readonly feederItems: Handler<'feederItems'>;
} {
  return { feeder: createFeeder(dependencies), feederItems: createFeederItems(dependencies) };
}
