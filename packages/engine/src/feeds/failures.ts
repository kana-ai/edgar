import {
  err,
  fingerprint,
  logCursor,
  ok,
  problem,
  sourceMarker,
  untrusted,
  type Gap,
  type LogEntry,
  type LogPage,
  type LogQuery,
  type LogSource,
  type ProviderError,
  type Result,
} from '@edgar/core';
import {
  transaction,
  type Database,
  type DatabaseFailure,
  type DatabaseTransaction,
} from '@edgar/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { errors } from '../error';
import { longestFailureText } from '../store/failure';
import { notReplay } from '../store/replay';

/** How old a failure must be before it is read, so a transaction that committed after a newer one is not stepped over. */
const settleSeconds = 60;

/** The most failed runs one read takes. */
const readLimit = 200;

const Cursor = z.strictObject({ at: z.iso.datetime(), id: z.uuid() });

type Cursor = z.output<typeof Cursor>;

/** The codes of a failed run that are Edgar's own fault whatever their kind: a stored step input that does not match, which Edgar wrote, though the same code refuses a caller's bad input, which starts no run; and an agent reply Edgar still could not read after it asked again. */
const ownCodes: readonly string[] = ['error_step_input_invalid', 'error_flow_answer_invalid'];

/** The start of every code an agent runtime fails with. */
const runtimeCodes = 'error_runtime_';

/** The kinds of a runtime failure that are the outside's doing, not Edgar's: a refused key, a refusal of access, a rate limit or a money cap. */
const outsideKinds: readonly string[] = ['rate_limited', 'unauthenticated', 'denied'];

const Failure = z.strictObject({
  code: z.string().min(1).max(200).nullable(),
  kind: z.string().max(40),
  message: z.string().max(longestFailureText).nullable(),
  fix: z.string().max(longestFailureText).nullable().exactOptional(),
  retry: z.string().max(20).nullable(),
  progress: z.string().max(40).nullable(),
});

/** A failure as a run stores it. */
type Failure = z.output<typeof Failure>;

/**
 * Tells whether a stored failure is Edgar's own fault: never one a retry may still clear; else a bug, a reply or stored input Edgar could not read, an outside call whose retries ran out, or an agent runtime's fault that is not a refused key, a refusal or a limit. A rate limit that recovered failed no run, so it is never read.
 * @param failure The stored failure.
 * @returns True when it is Edgar's own fault.
 */
function ownFault(failure: Failure): boolean {
  const { code, kind, retry } = failure;
  if (retry === 'temporary') return false;
  if (kind === 'internal' || retry === 'exhausted') return true;
  if (code === null) return false;
  return ownCodes.includes(code) || (code.startsWith(runtimeCodes) && !outsideKinds.includes(kind));
}

/** The same test as {@link ownFault}, in SQL over a run's stored failure, so the read takes only the runs it keeps. */
const ownFaultSql = sql<boolean>`(r.failure->>'retry' IS DISTINCT FROM 'temporary' AND (
  r.failure->>'kind' = 'internal' OR r.failure->>'retry' = 'exhausted'
  OR r.failure->>'code' IN (${sql.join(ownCodes)})
  OR (starts_with(r.failure->>'code', ${runtimeCodes}) AND r.failure->>'kind' NOT IN (${sql.join(outsideKinds)}))))`;

/** One failed run as the read finds it: its id, project, workflow, the last step that failed, when it ended and its stored failure. */
export interface FailedRun {
  readonly id: string;
  readonly project: string;
  readonly workflow: string;
  readonly step: string | null;
  readonly finishedAt: Date;
  readonly failure: unknown;
}

/**
 * Turns one failed run into a log line: its workflow and step as the service and its error code as the first line, so an incident groups by code and step, with its message after it, kept untrusted.
 * @param source The mount the lines are for.
 * @param run The failed run.
 * @returns The log line, or undefined when the stored failure is not Edgar's own fault.
 */
export function failureEntry(source: string, run: FailedRun): LogEntry | undefined {
  const failure = Failure.safeParse(run.failure);
  if (!failure.success) return undefined;
  if (!ownFault(failure.data)) return undefined;
  const { code, message } = failure.data;
  return {
    source,
    service: `${run.workflow}/${run.step ?? 'run'}`,
    timestamp: run.finishedAt.toISOString(),
    severity: 'error',
    text: untrusted(`${code ?? 'error_unknown'}\n${message ?? ''}`),
    labels: { run: run.id, project: run.project },
  };
}

/**
 * Reads where a read resumes: the saved cursor, the start of the asked range, or, with neither, the newest settled failure, so a new feed does not raise old failures.
 * @param query The read.
 * @returns The cursor, or undefined when the saved one cannot be read.
 */
function startOf(query: LogQuery): Cursor | undefined {
  if (query.cursor !== null && query.cursor !== undefined) {
    const [at, id] = query.cursor.split(' ');
    const parsed = Cursor.safeParse({ at, id });
    return parsed.success ? parsed.data : undefined;
  }
  if (query.since !== undefined)
    return { at: query.since, id: '00000000-0000-0000-0000-000000000000' };
  const at = new Date(Date.now() - settleSeconds * 1000).toISOString();
  return { at, id: 'ffffffff-ffff-ffff-ffff-ffffffffffff' };
}

/**
 * Reads the failed runs after a cursor whose failure is Edgar's own fault, oldest first: it settled, it is no replay, no feed of this mount started it, its ticket being one a feed item of this mount holds, which covers the item's own run, its retries and its revisions, its card is not one this mount's findings filed, as the filed cards record it, or as the mount's source marker in its latest version in a tracker's feed says, for a card filed before cards were recorded, so a run working on Edgar's own fault ticket never files another, and it is no window run of this mount, so filing that fails never files about itself.
 * shortcut: no index covers failed runs by end time, so each read scans the failed runs; add a partial index if a workspace keeps very many.
 * @param open The read's transaction.
 * @param mountId The edgar-self mount, whose own runs never count.
 * @param start Where the read resumes.
 * @param bounds The end of the asked range, if any, and the most rows.
 * @returns The failed runs.
 */
async function failedRuns(
  open: DatabaseTransaction,
  mountId: string,
  start: Cursor,
  bounds: { readonly until: string | null; readonly limit: number },
): Promise<FailedRun[]> {
  const rows = await open
    .selectFrom('runs as r')
    .innerJoin('projects as p', 'p.id', 'r.project_id')
    .select(['r.id', 'r.workflow', 'r.finished_at', 'r.failure', 'p.slug as project'])
    .select(
      sql<
        string | null
      >`(SELECT s.name FROM steps s WHERE s.run_id = r.id AND s.status = 'failed' ORDER BY s.seq DESC LIMIT 1)`.as(
        'step',
      ),
    )
    .where('r.status', '=', 'failed')
    .where(notReplay('r'))
    .where(ownFaultSql)
    .where(sql<boolean>`r.finished_at <= now() - make_interval(secs => ${settleSeconds})`)
    .where(sql<boolean>`(r.finished_at, r.id) > (${start.at}::timestamptz, ${start.id}::uuid)`)
    .where(
      sql<boolean>`(${bounds.until}::timestamptz IS NULL OR r.finished_at < ${bounds.until}::timestamptz)`,
    )
    .where(
      sql<boolean>`NOT EXISTS (SELECT 1 FROM feed_items i JOIN feeds f ON f.id = i.feed_id WHERE f.extension = ${mountId} AND i.upstream_id = r.ticket)`,
    )
    .where(sql<boolean>`r.input->>'source' IS DISTINCT FROM ${mountId}`)
    .where(
      sql<boolean>`NOT EXISTS (SELECT 1 FROM filed_cards c WHERE c.card = r.ticket AND c.source = ${mountId})`,
    )
    .where(
      sql<boolean>`NOT EXISTS (SELECT 1 FROM feeds f CROSS JOIN LATERAL (SELECT i.body FROM feed_items i WHERE i.feed_id = f.id AND i.upstream_id = r.ticket ORDER BY i.received_at DESC LIMIT 1) latest WHERE f.extension <> ${mountId} AND strpos(latest.body, ${sourceMarker(mountId)}) > 0)`,
    )
    .orderBy('r.finished_at')
    .orderBy('r.id')
    .limit(bounds.limit)
    .execute();
  return rows.flatMap(({ finished_at: finishedAt, ...row }) =>
    finishedAt === null ? [] : [{ ...row, finishedAt }],
  );
}

/**
 * Turns a database failure of the read into the source's failure, keeping its code, retry state and original.
 * @param failure The database failure.
 * @param mountId The mount the read was for.
 * @returns The provider error.
 */
function readFailed(failure: DatabaseFailure, mountId: string): ProviderError {
  return {
    code: failure.code,
    kind: failure.kind,
    message: failure.message,
    fix: failure.fix,
    retry: failure.retry,
    progress: failure.progress,
    vendorCode: failure.vendorCode,
    cause: failure.cause,
    provider: 'edgar',
    operation: 'failures.read',
    target: mountId,
  };
}

/**
 * Turns failed runs into log lines, each run whose failure cannot be read into a gap.
 * @param mountId The edgar-self mount.
 * @param runs The failed runs.
 * @returns The lines and the gaps.
 */
function linesOf(
  mountId: string,
  runs: readonly FailedRun[],
): { readonly entries: readonly LogEntry[]; readonly gaps: readonly Gap[] } {
  const entries: LogEntry[] = [];
  const gaps: Gap[] = [];
  for (const run of runs) {
    const entry = failureEntry(mountId, run);
    if (entry === undefined) gaps.push({ where: `run ${run.id}`, reason: 'unreadable' });
    else entries.push(entry);
  }
  return { entries, gaps };
}

/**
 * Reads the short keys of the cards this mount's findings filed for each incident, so a register of known decisions can name an incident by a card people know, such as ENG-412.
 * @param open The read's transaction.
 * @param mountId The edgar-self mount.
 * @param prints The incidents' fingerprints.
 * @returns The card keys of each incident, by fingerprint.
 */
async function filedKeys(
  open: DatabaseTransaction,
  mountId: string,
  prints: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  if (prints.length === 0) return new Map();
  const rows = await open
    .selectFrom('filed_cards')
    .select(['fingerprint', 'key'])
    .where('source', '=', mountId)
    .where('fingerprint', 'in', prints)
    .where('key', 'is not', null)
    .orderBy('filed_at')
    .execute();
  const keys = new Map<string, string[]>();
  for (const { fingerprint: print, key } of rows)
    if (print !== null && key !== null) keys.set(print, [...(keys.get(print) ?? []), key]);
  return keys;
}

/**
 * Labels each line with the keys of the cards filed for its incident, as `cards`, space separated; a line whose incident has no filed card is left as it is.
 * @param entries The lines.
 * @param keys The card keys of each incident, by fingerprint.
 * @returns The lines.
 */
function withCards(
  entries: readonly LogEntry[],
  keys: ReadonlyMap<string, readonly string[]>,
): LogEntry[] {
  return entries.map((entry) => {
    const cards = keys.get(fingerprint(entry));
    return cards === undefined
      ? entry
      : { ...entry, labels: { ...entry.labels, cards: cards.join(' ') } };
  });
}

/**
 * Reads one page of failed runs as log lines.
 * @param database The worker's database.
 * @param mountId The edgar-self mount.
 * @param query The cursor or range, and the most lines.
 * @returns The page, or `error_failure_cursor_invalid` or the database failure.
 */
async function readFailures(
  database: Database,
  mountId: string,
  query: LogQuery,
): Promise<Result<LogPage, ProviderError>> {
  const start = startOf(query);
  if (start === undefined) {
    const found = problem(errors, 'error_failure_cursor_invalid', { mount: mountId });
    const facts = { provider: 'edgar', operation: 'failures.read', target: mountId };
    return err({
      ...found,
      retry: 'permanent',
      progress: 'not_sent',
      vendorCode: undefined,
      cause: undefined,
      ...facts,
    });
  }
  const limit = Math.max(1, Math.min(query.limit, readLimit));
  const until = query.until ?? null;
  const read = await transaction(
    database,
    async (open) => {
      const runs = await failedRuns(open, mountId, start, { until, limit });
      const lines = linesOf(mountId, runs);
      const keys = await filedKeys(open, mountId, lines.entries.map(fingerprint));
      return ok({ runs, gaps: lines.gaps, entries: withCards(lines.entries, keys) });
    },
    { signal: query.signal },
  );
  if (!read.ok) return err(readFailed(read.error, mountId));
  const { runs, gaps, entries } = read.value;
  const last = runs.at(-1);
  const next = last === undefined ? start : { at: last.finishedAt.toISOString(), id: last.id };
  const bytes = entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.text, 'utf8'), 0);
  const cursor = logCursor.parse(`${next.at} ${next.id}`);
  return ok({
    entries,
    cursor,
    gaps,
    bytes: Math.max(bytes, gaps.length),
    complete: runs.length < limit,
  });
}

/**
 * Builds the source of Edgar's own failures: failed runs whose failure is Edgar's own fault, read from the database, leaving out every run the given mount's feeds started, so its incident runs never feed it again.
 * @param database The worker's database.
 * @param mountId The edgar-self mount.
 * @returns The log source.
 */
export function failureLog(database: Database, mountId: string): LogSource {
  return { read: (query) => readFailures(database, mountId, query) };
}
