import {
  atLeast,
  err,
  logCursor,
  ok,
  problem,
  untrusted,
  type LogEntry,
  type LogPage,
  type LogQuery,
  type LogSource,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { notSent } from '../client/mapping';
import type { Session } from '../client/rest';
import { errors } from '../error';
import { cursorShape, pageLimit, readPage, type Incident } from './page';

/** What the history source is built from: its session and the clock. */
export interface HistoryContext {
  readonly session: Session;
  readonly now: () => number;
}

/** How far back a read with no time range starts. */
const lookbackMilliseconds = 24 * 3_600_000;

/**
 * Turns one downtime incident into a log line: an error of the monitor, with the reason and the monitor's name untrusted.
 * @param incident The incident.
 * @returns The log entry.
 */
function entryOf(incident: Incident): LogEntry {
  const back = incident.resolvedAt === null ? 'still down' : `back up at ${incident.resolvedAt}`;
  const name = incident.monitor.friendlyName ?? '';
  return {
    source: 'uptimerobot',
    service: `monitor ${incident.monitor.id}`,
    timestamp: incident.startedAt,
    severity: 'error',
    text: untrusted(`${name}: down, ${incident.reason}; ${back}`),
    labels: { monitor: String(incident.monitor.id), incident: incident.id },
  };
}

/**
 * Reads one page of downtime incidents in the query's time range, or from the last day.
 * shortcut: the query's filter is not used, since UptimeRobot has no filter language; add one when a caller needs it.
 * @param context The session and the clock.
 * @param query The time range, the cursor of the next page, the severity floor and the bounds.
 * @returns The page of log lines, or the classified failure.
 */
async function readHistory(
  context: HistoryContext,
  query: LogQuery,
): Promise<Result<LogPage, ProviderError>> {
  const cursor = query.cursor ?? undefined;
  if (cursor !== undefined && !cursorShape.test(cursor))
    return err(
      notSent(problem(errors, 'error_uptimerobot_cursor_invalid'), {
        operation: 'incidents.list',
        target: undefined,
      }),
    );
  if (query.minSeverity !== undefined && !atLeast('error', query.minSeverity))
    return ok({ entries: [], cursor: query.cursor ?? null, gaps: [], bytes: 0, complete: true });
  const since = query.since ?? new Date(context.now() - lookbackMilliseconds).toISOString();
  const params = new URLSearchParams({
    type: 'Downtime',
    limit: String(Math.min(query.limit, pageLimit)),
    started_after: since,
  });
  if (query.until !== undefined) params.set('started_before', query.until);
  if (cursor !== undefined) params.set('cursor', cursor);
  const page = await readPage(context.session, params, query.signal, query.maxBytes);
  if (!page.ok) return page;
  const { incidents, unreadable, next, bytes } = page.value;
  return ok({
    entries: incidents.slice(0, query.limit).map(entryOf),
    cursor: next === undefined ? null : logCursor.parse(next),
    gaps: unreadable > 0 ? [{ where: 'uptimerobot incidents', reason: 'unreadable' }] : [],
    bytes,
    complete: next === undefined,
  });
}

/**
 * Builds the history source: the account's downtime incidents as log lines, so an agent can read when a monitor went down and why.
 * @param context The session and the clock.
 * @returns The log source.
 */
export function historySource(context: HistoryContext): LogSource {
  return { read: (query) => readHistory(context, query) };
}
