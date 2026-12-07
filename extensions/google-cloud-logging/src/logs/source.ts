import {
  err,
  fromThrowing,
  logCursor,
  ok,
  problem,
  type Fetcher,
  type LogCursor,
  type LogPage,
  type LogQuery,
  type LogSource,
  type ProviderError,
  type Result,
} from '@edgar/core';
import { z } from 'zod';
import type { TokenSource } from '../auth/token';
import { badAnswer, notSent, type Call } from '../client/mapping';
import { post } from '../client/rest';
import { errors } from '../error';
import { CloudEntry, googleSeverity, insertShape, logEntryOf, stampShape } from './entry';

/** Google Cloud Logging's entries:list endpoint. */
export const listEndpoint = 'https://logging.googleapis.com/v2/entries:list';

/** What the Google Cloud Logging source reads: the project, a standing filter, and the pattern that finds a build's commit id in an entry's text. */
export interface CloudOptions {
  readonly projectId: string;
  readonly filter?: string | undefined;
  readonly commitPattern?: string | undefined;
}

/** What the source is built from: its options, the guarded fetcher, the token source and the clock. */
export interface CloudContext {
  readonly options: CloudOptions;
  readonly fetch: Fetcher;
  readonly tokens: TokenSource;
  readonly now: () => number;
}

const pageSize = 50;

const pageLimit = 20;

const firstLookbackMilliseconds = 15 * 60_000;

const sameStampLimit = 20;

const cursorLimit = 1024;

const Cursor = z.strictObject({
  t: z.string().regex(stampShape),
  i: z.array(z.string().regex(insertShape)).max(sameStampLimit),
});

type Cursor = z.output<typeof Cursor>;

const Answer = z.object({
  entries: z.array(z.unknown()).max(1000).optional(),
  nextPageToken: z.string().max(4096).optional(),
});

const call: Call = { operation: 'entries.list', target: undefined };

/**
 * Parses a saved cursor: the last timestamp read and the insert ids already read at it.
 * @param cursor The cursor; none starts from the last few minutes.
 * @returns The cursor, or `error_google_logging_cursor_invalid`, never sent.
 */
function readCursor(
  cursor: LogCursor | null | undefined,
): Result<Cursor | undefined, ProviderError> {
  if (cursor === null || cursor === undefined) return ok(undefined);
  const json = fromThrowing(
    (): unknown => JSON.parse(cursor),
    () => undefined,
  );
  const parsed = Cursor.safeParse(json.ok ? json.value : undefined);
  if (parsed.success) return ok(parsed.data);
  return err(
    notSent(problem(errors, 'error_google_logging_cursor_invalid'), call, parsed.error.issues),
  );
}

/**
 * Builds the Logging filter of a read: the standing filter, the query filter, the time range from the cursor or the query, and the severity floor.
 * @param context The options and the clock.
 * @param query The query.
 * @param at The saved cursor, if any.
 * @returns The filter.
 */
function filterOf(context: CloudContext, query: LogQuery, at: Cursor | undefined): string {
  const since =
    at?.t ?? query.since ?? new Date(context.now() - firstLookbackMilliseconds).toISOString();
  return [
    context.options.filter === undefined ? undefined : `(${context.options.filter})`,
    query.filter === undefined ? undefined : `(${query.filter})`,
    `timestamp >= ${JSON.stringify(since)}`,
    query.until === undefined ? undefined : `timestamp <= ${JSON.stringify(query.until)}`,
    query.minSeverity === undefined
      ? undefined
      : `severity >= ${googleSeverity[query.minSeverity]}`,
  ]
    .filter((part) => part !== undefined)
    .join(' AND ');
}

/** Where the next read starts, and whether insert ids read at its timestamp did not fit, so the next read may bring those lines again. */
interface Advanced {
  readonly cursor: Cursor | undefined;
  readonly dropped: boolean;
}

/**
 * Moves the cursor past the entries just read, keeping as many of the newest insert ids read at the last timestamp as fit the cursor's limits, so a re-read skips them.
 * @param at The saved cursor.
 * @param entries The entries read, oldest first.
 * @returns The new cursor, and whether some insert ids were left out of it.
 */
function advance(at: Cursor | undefined, entries: readonly CloudEntry[]): Advanced {
  const last = entries.at(-1);
  if (last === undefined) return { cursor: at, dropped: false };
  const same = entries
    .filter((entry) => entry.timestamp === last.timestamp)
    .map((entry) => entry.insertId);
  const kept = at?.t === last.timestamp ? [...at.i, ...same] : same;
  let ids = kept.slice(-sameStampLimit);
  while (JSON.stringify({ t: last.timestamp, i: ids }).length > cursorLimit) ids = ids.slice(1);
  return { cursor: { t: last.timestamp, i: ids }, dropped: ids.length < kept.length };
}

/**
 * Reads one page of entries.
 * @param context The fetcher, the tokens and the project.
 * @param body The request body without its page token.
 * @param pageToken The page token, if any.
 * @param budget The byte budget of the answer.
 * @param signal Cancels the call.
 * @returns The entries, the next page token, the bytes and whether the budget cut the page, or the classified failure.
 */
export async function page(
  context: CloudContext,
  body: Readonly<Record<string, unknown>>,
  pageToken: string | undefined,
  budget: number,
  signal: AbortSignal,
) {
  const token = await context.tokens.token(signal);
  if (!token.ok) return token;
  const headers = {
    authorization: `Bearer ${token.value.reveal()}`,
    'content-type': 'application/json',
  };
  const request = { ...call, fetch: context.fetch, url: listEndpoint, headers, budget };
  const answer = await post({ ...request, body: JSON.stringify({ ...body, pageToken }) }, signal);
  if (!answer.ok) return answer;
  const { bytes, cut } = answer.value;
  if (cut) return ok({ read: [], unreadable: 0, next: undefined, bytes, cut });
  const parsed = Answer.safeParse(answer.value.json);
  if (!parsed.success) return err(badAnswer(call, parsed.error.issues));
  const entries = (parsed.data.entries ?? []).map((entry) => CloudEntry.safeParse(entry));
  const read = entries.flatMap((entry) => (entry.success ? [entry.data] : []));
  return ok({
    read,
    unreadable: entries.length - read.length,
    next: parsed.data.nextPageToken,
    bytes,
    cut,
  });
}

/** What the pages of one read gave: the new entries, the bytes, the entries that did not parse, and whether more remain. */
interface Pages {
  readonly kept: readonly CloudEntry[];
  readonly bytes: number;
  readonly unreadable: number;
  readonly more: boolean;
}

/**
 * Reads pages until the limit, the byte budget, the page bound or the last page; entries already read at the cursor's timestamp are skipped, and a page the budget cut ends the read for the next one to take.
 * @param context The fetcher, the tokens and the project.
 * @param query The query.
 * @param body The request body.
 * @param at The saved cursor, if any.
 * @returns The pages, or the classified failure; a first page over the whole budget is a bad answer.
 */
async function readPages(
  context: CloudContext,
  query: LogQuery,
  body: Readonly<Record<string, unknown>>,
  at: Cursor | undefined,
): Promise<Result<Pages, ProviderError>> {
  const seen = new Set(at?.i ?? []);
  const kept: CloudEntry[] = [];
  let token: string | undefined;
  let [bytes, unreadable, pages, more] = [0, 0, 0, true];
  while (more && kept.length < query.limit && bytes < query.maxBytes && pages < pageLimit) {
    const read = await page(context, body, token, query.maxBytes - bytes, query.signal);
    if (!read.ok) return read;
    if (read.value.cut && pages === 0)
      return err(badAnswer(call, 'one page is over the byte budget'));
    [bytes, pages] = [bytes + read.value.bytes, pages + 1];
    if (read.value.cut) break;
    const fresh = read.value.read.filter(
      (entry) => !(entry.timestamp === at?.t && seen.has(entry.insertId)),
    );
    kept.push(...fresh);
    unreadable += read.value.unreadable;
    [token, more] = [read.value.next, read.value.next !== undefined];
  }
  return ok({ kept, bytes, unreadable, more });
}

/**
 * Reads entries after the cursor, oldest first.
 * @param context The fetcher, the tokens, the project and the clock.
 * @param query The query.
 * @param pattern The compiled `commitPattern`, if the workspace set one.
 * @returns The page, or the classified failure.
 */
async function readEntries(
  context: CloudContext,
  query: LogQuery,
  pattern: RegExp | undefined,
): Promise<Result<LogPage, ProviderError>> {
  const at = readCursor(query.cursor);
  if (!at.ok) return at;
  const body = {
    resourceNames: [`projects/${context.options.projectId}`],
    filter: filterOf(context, query, at.value),
    orderBy: 'timestamp asc',
    pageSize: Math.min(pageSize, query.limit),
  };
  const read = await readPages(context, query, body, at.value);
  if (!read.ok) return read;
  const { kept, bytes, unreadable, more } = read.value;
  const taken = kept.slice(0, query.limit);
  const next = advance(at.value, taken);
  const where = `project ${context.options.projectId}`;
  return ok({
    entries: taken.map((entry) => logEntryOf(entry, pattern)),
    cursor:
      next.cursor === undefined
        ? (query.cursor ?? null)
        : logCursor.parse(JSON.stringify(next.cursor)),
    gaps: [
      ...(unreadable > 0 ? [{ where, reason: 'unreadable' as const }] : []),
      ...(next.dropped ? [{ where, reason: 'line_limit' as const }] : []),
    ],
    bytes,
    complete: !more && taken.length === kept.length,
  });
}

/**
 * Builds the Google Cloud Logging source of one project.
 * @param context The options, the guarded fetcher, the token source and the clock.
 * @returns The log source.
 */
export function cloudSource(context: CloudContext): LogSource {
  const named = context.options.commitPattern;
  const pattern = named === undefined ? undefined : new RegExp(named, 'u');
  return { read: (query) => readEntries(context, query, pattern) };
}
