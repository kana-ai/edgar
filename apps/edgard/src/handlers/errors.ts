import type { OutputOf, RunState } from '@edgar/contracts';
import { ok } from '@edgar/core';
import { read, type Database, type JsonValue } from '@edgar/database';
import { sql, type RawBuilder } from 'kysely';
import type { Handler, HandlerContext } from '../http/pipeline';
import { itemOutcome } from './format';
import { canSee } from './projects';

/** What the errors handler needs: the database. */
export interface ErrorsDependencies {
  readonly database: Database;
}

/** Which kinds of error a page reads: the projects the caller may see among those asked for, the log feeder asked for, how many kinds to skip, and how many to read. */
interface ErrorPage {
  readonly projects: readonly string[];
  readonly source: string | undefined;
  readonly offset: number;
  readonly limit: number;
}

/** One kind of error, with its newest sighting's text and its newest incident's state and run. */
interface ErrorRow {
  readonly id: string;
  readonly source: string;
  readonly project: string;
  readonly title: string;
  readonly body: string;
  readonly seen: number;
  readonly incidents: number;
  readonly first_seen_at: Date | null;
  readonly last_seen_at: Date | null;
  readonly state: 'open' | 'closed' | 'merged' | null;
  readonly run_id: string | null;
  readonly status: RunState | null;
  readonly failure: JsonValue | null;
  readonly wait_signal: string | null;
}

/**
 * Groups the sightings log feeders stored into kinds of error, one per log feeder, project and fingerprint: each incident counted once by its newest version, its times seen summed, and its newest sighting kept.
 * @param page The projects and the log feeder.
 * @returns The `kinds` common table.
 */
function kindsOf(page: ErrorPage): RawBuilder<unknown> {
  const source = page.source === undefined ? sql`TRUE` : sql`f.extension = ${page.source}`;
  return sql`
    sightings AS (
      SELECT DISTINCT ON (i.feed_id, i.upstream_id)
        i.id, i.fingerprint, i.seen_count, i.first_seen_at, i.last_seen_at, i.received_at,
        f.extension AS source, p.slug AS project
      FROM feed_items i
      JOIN feeds f ON f.id = i.feed_id
      JOIN projects p ON p.id = f.project_id
      WHERE i.fingerprint IS NOT NULL AND f.archived_at IS NULL AND p.archived_at IS NULL
        AND p.slug = ANY(${page.projects}::text[]) AND ${source}
      ORDER BY i.feed_id, i.upstream_id, i.received_at DESC, i.id DESC
    ),
    kinds AS (
      SELECT source, project, fingerprint,
        coalesce(sum(seen_count), 0)::int AS seen,
        count(*)::int AS incidents,
        min(first_seen_at) AS first_seen_at,
        max(last_seen_at) AS last_seen_at,
        max(coalesce(last_seen_at, received_at)) AS newest,
        (array_agg(id ORDER BY coalesce(last_seen_at, received_at) DESC, received_at DESC))[1] AS latest
      FROM sightings
      GROUP BY source, project, fingerprint
    )`;
}

/**
 * Reads one page of the kinds of error, newest sighting first, with the state and run of each one's newest incident, and how many kinds there are in all.
 * @param reader The read connection.
 * @param page The page asked for.
 * @returns The rows and the count.
 */
async function errorRows(
  reader: Database,
  page: ErrorPage,
): Promise<{ readonly rows: readonly ErrorRow[]; readonly count: number }> {
  const kinds = kindsOf(page);
  const [rows, total] = await Promise.all([
    sql<ErrorRow>`
      WITH ${kinds}
      SELECT i.id, k.source, k.project, i.title, left(i.body, 4000) AS body, k.seen, k.incidents,
        k.first_seen_at, k.last_seen_at, u.state, r.id AS run_id, r.status, r.failure, r.wait_signal
      FROM kinds k
      JOIN feed_items i ON i.id = k.latest
      CROSS JOIN LATERAL (
        SELECT x.state FROM feed_items x
        WHERE x.feed_id = i.feed_id AND x.upstream_id = i.upstream_id
        ORDER BY x.received_at DESC, x.id DESC LIMIT 1
      ) u
      LEFT JOIN LATERAL (
        SELECT x.run_id FROM feed_items x
        WHERE x.feed_id = i.feed_id AND x.upstream_id = i.upstream_id AND x.run_id IS NOT NULL
        ORDER BY x.received_at DESC, x.id DESC LIMIT 1
      ) started ON TRUE
      LEFT JOIN runs r ON r.id = started.run_id
      ORDER BY k.newest DESC, k.fingerprint, k.project
      OFFSET ${page.offset} LIMIT ${page.limit}`.execute(reader),
    sql<{ n: number }>`WITH ${kinds} SELECT count(*)::int AS n FROM kinds`.execute(reader),
  ]);
  return { rows: rows.rows, count: total.rows[0]?.n ?? 0 };
}

/**
 * Lists the log feeders and projects that brought in any error, among the projects the caller may see, for the filters.
 * @param reader The read connection.
 * @param projects The projects the caller may see.
 * @returns The log feeders and the projects, each sorted.
 */
async function errorFacets(
  reader: Database,
  projects: readonly string[],
): Promise<Pick<OutputOf<'errors'>, 'sources' | 'projects'>> {
  const found = await sql<{ source: string; project: string }>`
    SELECT DISTINCT f.extension AS source, p.slug AS project
    FROM feeds f JOIN projects p ON p.id = f.project_id
    WHERE f.archived_at IS NULL AND p.archived_at IS NULL AND p.slug = ANY(${projects}::text[])
      AND EXISTS (SELECT 1 FROM feed_items i WHERE i.feed_id = f.id AND i.fingerprint IS NOT NULL)`.execute(
    reader,
  );
  const sorted = (values: readonly string[]) => [...new Set(values)].sort();
  return {
    sources: sorted(found.rows.map((row) => row.source)),
    projects: sorted(found.rows.map((row) => row.project)),
  };
}

/**
 * Shapes one kind of error for the API.
 * @param row The row.
 * @returns The kind of error.
 */
function errorOf(row: ErrorRow): OutputOf<'errors'>['errors'][number] {
  return {
    id: row.id,
    source: row.source,
    project: row.project,
    title: row.title.slice(0, 300),
    body: row.body,
    seen: row.seen,
    incidents: row.incidents,
    firstSeenAt: row.first_seen_at?.toISOString() ?? null,
    lastSeenAt: row.last_seen_at?.toISOString() ?? null,
    state: row.state,
    run:
      row.run_id === null || row.status === null
        ? null
        : { runId: row.run_id, state: row.status, outcome: itemOutcome(row, row.status) },
  };
}

/**
 * Lists the live projects the caller may see.
 * @param reader The read connection.
 * @param context The caller.
 * @returns Their slugs.
 */
async function visibleProjects(reader: Database, context: HandlerContext): Promise<string[]> {
  const rows = await reader
    .selectFrom('projects')
    .select('slug')
    .where('archived_at', 'is', null)
    .execute();
  return rows.map((row) => row.slug).filter((slug) => canSee(context.scope, slug));
}

/**
 * Builds the handler that lists one page of the kinds of error log feeders brought in to the projects the caller may see, newest sighting first, kept to one log feeder or project when named, with how many kinds there are and which log feeders and projects brought any in.
 * @param dependencies The database.
 * @returns The handler.
 */
export function createErrors(dependencies: ErrorsDependencies): Handler<'errors'> {
  return async (input, context) => {
    const loaded = await read(dependencies.database, async (reader) => {
      const visible = await visibleProjects(reader, context);
      const projects = visible.filter(
        (slug) => input.project === undefined || slug === input.project,
      );
      const page = {
        projects,
        source: input.source,
        offset: input.offset ?? 0,
        limit: input.limit,
      };
      const [found, facets] = await Promise.all([
        errorRows(reader, page),
        errorFacets(reader, visible),
      ]);
      return { found, facets };
    });
    if (!loaded.ok) return loaded;
    const { found, facets } = loaded.value;
    return ok({ errors: found.rows.map(errorOf), count: found.count, ...facets });
  };
}
