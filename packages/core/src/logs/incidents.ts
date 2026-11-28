import { z } from 'zod';
import { errors } from '../error';
import type { ProviderError } from '../errors/provider';
import { silentLogger, type Logger } from '../extension/context';
import { fromThrowing } from '../result/capture';
import { problem } from '../result/problem';
import { err, ok, type Result } from '../result/value';
import {
  feedPosition,
  upstreamId,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type PollPage,
} from '../sources/feeder';
import { fence, untrusted } from '../sources/fence';
import {
  atLeast,
  logCursor,
  readBytes,
  sweepBytes,
  type Gap,
  type LogCursor,
  type LogEntry,
  type LogSource,
  type Severity,
} from './entry';
import { fingerprint, template } from './fingerprint';

/** The start of the author id of every item an incident feeder makes; trust reads it to tell an incident from an item a person wrote. */
export const incidentAuthor = 'logs:';

/** The start of the author id of every security alert a feeder makes, such as `dependabot:acme/api`; trust reads it like an incident's. */
export const alertAuthor = 'dependabot:';

/** The start of the author id of every finding a scanner feeder makes, such as `finding:aikido`; trust reads it like an incident's. */
export const findingAuthor = 'finding:';

/** How an incident feeder turns log lines into work: its source name, the severity floor, the daily cap, the quiet window, where its items link to, and whether a quiet incident gets a closed version. */
export interface IncidentOptions {
  readonly source: string;
  readonly minSeverity: Severity;
  readonly dailyCap: number;
  readonly windowMinutes: number;
  readonly log?: Logger | undefined;
  readonly link?: string | undefined;
  readonly resolve?: boolean | undefined;
}

const readLimit = 1000;

const openLimit = 12;

const sampleLimit = 3;

const Open = z.tuple([
  z.string().regex(/^[0-9a-f]{16}$/),
  z.int().min(0),
  z.int().min(0),
  z.int().min(1),
]);

const Position = z.strictObject({
  cursor: logCursor.nullable(),
  day: z.iso.date().nullable(),
  raised: z.int().min(0),
  open: z.array(Open).max(openLimit),
});

type Position = z.output<typeof Position>;

/** An open incident: when it opened, when its kind was last seen, and how often. */
interface Window {
  opened: number;
  last: number;
  count: number;
}

/** The lines of one incident read in this poll. */
interface Touched {
  readonly key: string;
  readonly window: Window;
  readonly samples: LogEntry[];
  top: Severity;
}

/** What one poll tallied: the day and incidents raised on it, the open windows, what it touched and what the cap dropped. */
interface Tally {
  day: string | null;
  raised: number;
  dropped: number;
  readonly open: Map<string, Window>;
  readonly touched: Map<string, Touched>;
}

/** What one sweep read: the lines, the skipped bytes, where it ended and whether it caught up. */
interface Sweep {
  readonly entries: readonly LogEntry[];
  readonly gaps: readonly Gap[];
  readonly cursor: LogCursor | null;
  readonly complete: boolean;
}

/**
 * Parses a saved position; null starts from the newest lines.
 * @param options The feeder options, for the problem.
 * @param position The saved position.
 * @returns The position, or `error_log_position_invalid`, never sent anywhere.
 */
function readPosition(
  options: IncidentOptions,
  position: FeedPosition | null,
): Result<Position, ProviderError> {
  if (position === null) return ok({ cursor: null, day: null, raised: 0, open: [] });
  const json = fromThrowing(
    (): unknown => JSON.parse(position),
    () => undefined,
  );
  const parsed = Position.safeParse(json.ok ? json.value : undefined);
  if (parsed.success) return ok(parsed.data);
  const found = problem(errors, 'error_log_position_invalid', { source: options.source });
  return err({
    ...found,
    retry: 'permanent',
    progress: 'not_sent',
    provider: options.source,
    operation: 'logs.poll',
    vendorCode: undefined,
    target: undefined,
    cause: parsed.error.issues,
  });
}

/**
 * Reads a source until it is caught up, the sweep budget is spent, or a read brings nothing.
 * @param source The log source.
 * @param options The feeder options.
 * @param cursor Where the last sweep ended.
 * @param signal Cancels the reads.
 * @returns What the sweep read, or the source's failure.
 */
async function sweep(
  source: LogSource,
  options: IncidentOptions,
  cursor: LogCursor | null,
  signal: AbortSignal,
): Promise<Result<Sweep, ProviderError>> {
  const entries: LogEntry[] = [];
  const gaps: Gap[] = [];
  let used = 0;
  let at = cursor;
  for (let reads = 0; reads < sweepBytes / readBytes; reads += 1) {
    const maxBytes = Math.min(readBytes, sweepBytes - used);
    const query = { cursor: at, minSeverity: options.minSeverity, limit: readLimit, maxBytes };
    const page = await source.read({ ...query, signal });
    if (!page.ok) return page;
    entries.push(...page.value.entries);
    gaps.push(...page.value.gaps);
    used += page.value.bytes;
    at = page.value.cursor ?? at;
    if (page.value.complete) return ok({ entries, gaps, cursor: at, complete: true });
    if (page.value.bytes === 0 || used >= sweepBytes) break;
  }
  return ok({ entries, gaps, cursor: at, complete: false });
}

/**
 * Puts one line into its incident: the open window of its kind while it keeps coming within the quiet window, else a new incident while the day's cap allows.
 * @param tally The poll's tally, changed in place.
 * @param entry The line.
 * @param options The feeder options.
 * @returns Nothing; a line over the cap only counts as dropped.
 */
function place(tally: Tally, entry: LogEntry, options: IncidentOptions): void {
  const at = Math.floor(Date.parse(entry.timestamp) / 1000);
  if (!Number.isFinite(at)) return;
  const kind = fingerprint(entry);
  const known = tally.open.get(kind);
  let window = known;
  if (known !== undefined && at - known.last < options.windowMinutes * 60) {
    known.last = Math.max(known.last, at);
    known.count += 1;
  } else {
    const day = new Date(at * 1000).toISOString().slice(0, 10);
    if (tally.day === null || day > tally.day) [tally.day, tally.raised] = [day, 0];
    if (tally.raised >= options.dailyCap) {
      tally.dropped += 1;
      return;
    }
    tally.raised += 1;
    window = { opened: at, last: at, count: 1 };
    tally.open.set(kind, window);
  }
  if (window === undefined) return;
  const key = `${kind}-${window.opened}`;
  const touched = tally.touched.get(key) ?? { key, window, samples: [], top: entry.severity };
  if (touched.samples.length < sampleLimit) touched.samples.push(entry);
  if (!atLeast(touched.top, entry.severity)) touched.top = entry.severity;
  tally.touched.set(key, touched);
}

/**
 * Builds the feed item of one incident: its kind and opening time as id, its last sighting as version, and every log text untrusted and fenced.
 * @param touched The incident.
 * @param gaps What the sweep skipped, named in the body.
 * @param options The feeder options.
 * @returns The feed item.
 */
function itemOf(touched: Touched, gaps: readonly Gap[], options: IncidentOptions): FeedItem {
  const [first] = touched.samples;
  const service = first?.service ?? 'unknown';
  const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
  const { opened, last, count } = touched.window;
  const lines = [
    `Log incident from ${options.source}, service ${service}, severity ${touched.top}.`,
    `Seen ${count} times from ${iso(opened)} to ${iso(last)}.`,
    ...gaps.slice(0, 5).map((gap) => `Some lines were not read: ${gap.where} (${gap.reason}).`),
    'Sample lines:',
    ...touched.samples.map((sample) =>
      fence(sample.text, `${options.source} log of ${sample.service}`, { maxBytes: 2048 }),
    ),
  ];
  return {
    upstreamId: upstreamId.parse(touched.key),
    version: iso(last),
    author: { id: `${incidentAuthor}${options.source}`, email: undefined },
    title: untrusted(`${service}: ${template(first?.text ?? '')}`),
    body: untrusted(lines.join('\n')),
    labels: ['incident', touched.top],
    url: options.link ?? '',
    state: 'open',
  };
}

/**
 * Closes the incidents that stayed quiet for their window: measured from the newest line read, or from now once the source is caught up, so a lagging sweep never closes one early.
 * @param tally The poll's tally; a closed incident leaves its open windows.
 * @param complete Whether the sweep caught up.
 * @param options The feeder options.
 * @returns One closed item per incident closed, versioned at the end of its quiet window.
 */
function resolveQuiet(tally: Tally, complete: boolean, options: IncidentOptions): FeedItem[] {
  const quiet = options.windowMinutes * 60;
  const newest = Math.max(0, ...[...tally.open.values()].map((window) => window.last));
  const until = complete ? Math.max(newest, Math.floor(Date.now() / 1000)) : newest;
  const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();
  const closed: FeedItem[] = [];
  for (const [kind, window] of tally.open) {
    if (until - window.last < quiet) continue;
    tally.open.delete(kind);
    closed.push({
      upstreamId: upstreamId.parse(`${kind}-${window.opened}`),
      version: iso(window.last + quiet),
      author: { id: `${incidentAuthor}${options.source}`, email: undefined },
      title: untrusted(`Resolved ${options.source} incident ${kind}`),
      body: untrusted(
        `No new occurrence for ${options.windowMinutes} minutes after ${iso(window.last)}. Seen ${window.count} times from ${iso(window.opened)}.`,
      ),
      labels: ['incident', 'resolved'],
      url: options.link ?? '',
      state: 'closed',
    });
  }
  return closed;
}

/**
 * Writes the next position: the source cursor, the day's count, and the incidents still inside their quiet window, newest first, capped.
 * @param cursor Where the sweep ended.
 * @param tally The poll's tally.
 * @param options The feeder options.
 * @returns The feed position.
 */
function nextPosition(
  cursor: LogCursor | null,
  tally: Tally,
  options: IncidentOptions,
): FeedPosition {
  const windows = [...tally.open.entries()];
  const newest = Math.max(0, ...windows.map(([, window]) => window.last));
  const open = windows
    .filter(([, window]) => newest - window.last < options.windowMinutes * 60)
    .toSorted(([, left], [, right]) => right.last - left.last)
    .slice(0, openLimit)
    .map(([kind, window]) => [kind, window.opened, window.last, window.count]);
  return feedPosition.parse(JSON.stringify({ cursor, day: tally.day, raised: tally.raised, open }));
}

/**
 * Reads one sweep of a log source and turns its serious lines into incidents.
 * @param source The log source.
 * @param options The feeder options.
 * @param position Where the last poll ended.
 * @param signal Cancels the reads.
 * @returns One item per incident the sweep touched, or the failure.
 */
async function pollIncidents(
  source: LogSource,
  options: IncidentOptions,
  position: FeedPosition | null,
  signal: AbortSignal,
): Promise<Result<PollPage, ProviderError>> {
  const at = readPosition(options, position);
  if (!at.ok) return at;
  const read = await sweep(source, options, at.value.cursor, signal);
  if (!read.ok) return read;
  const open = new Map(
    at.value.open.map(([kind, opened, last, count]) => [kind, { opened, last, count }]),
  );
  const tally: Tally = { ...at.value, dropped: 0, open, touched: new Map() };
  const serious = read.value.entries.filter((entry) =>
    atLeast(entry.severity, options.minSeverity),
  );
  for (const entry of serious.toSorted(
    (left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp),
  ))
    place(tally, entry, options);
  const log = options.log ?? silentLogger;
  if (tally.dropped > 0)
    log.warn('log incidents over the daily cap were dropped', {
      source: options.source,
      dropped: tally.dropped,
      cap: options.dailyCap,
    });
  for (const gap of read.value.gaps.slice(0, 5))
    log.warn('log lines were skipped', { source: options.source, ...gap });
  const items = [...tally.touched.values()].map((touched) =>
    itemOf(touched, read.value.gaps, options),
  );
  if (options.resolve === true) items.push(...resolveQuiet(tally, read.value.complete, options));
  return ok({
    items,
    next: nextPosition(read.value.cursor, tally, options),
    complete: read.value.complete,
  });
}

/**
 * Builds a feeder that turns error storms in a log source into incidents: one item per kind of error per quiet window, at most a daily cap of new ones, with the log text untrusted and fenced.
 * @param source The log source.
 * @param options The source name, severity floor, daily cap, quiet window, logger, link and whether quiet incidents close; a cap or window below one is a bug and throws.
 * @returns The feeder, marked as machine-written; its position holds the source cursor and the open incidents.
 */
export function incidentFeeder(source: LogSource, options: IncidentOptions): Feeder {
  if (!Number.isInteger(options.dailyCap) || options.dailyCap < 1)
    throw new RangeError('dailyCap must be a positive whole number');
  if (!Number.isInteger(options.windowMinutes) || options.windowMinutes < 1)
    throw new RangeError('windowMinutes must be a positive whole number');
  return {
    machine: true,
    poll: (position, signal) => pollIncidents(source, options, position, signal),
  };
}
