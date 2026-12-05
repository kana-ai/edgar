import { z } from 'zod';
import type { ProviderError } from '../errors/provider';
import { silentLogger, type Logger } from '../extension/context';
import { ok, type Result } from '../result/value';
import {
  feedPosition,
  savedPosition,
  upstreamId,
  type FeedItem,
  type FeedPosition,
  type Feeder,
  type PollPage,
} from '../sources/feeder';
import { fence, untrusted } from '../sources/fence';
import { placeLabels, projectLabel, type Placement } from '../sources/routing';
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
import { fingerprint, headline } from './fingerprint';

/** A full commit id, the only kind a sighting carries. */
const fullCommit = /^[0-9a-f]{40}$/;

/** The start of the author id of every item an incident feeder makes; trust reads it to tell an incident from an item a person wrote. */
export const incidentAuthor = 'logs:';

/** The start of the author id of every finding a scanner feeder makes, such as `finding:scanner`; trust reads it like an incident's. */
export const findingAuthor = 'finding:';

/** How an incident feeder turns log lines into work: its source mount, the name people know the source by, such as Cloud Logging, the severity floor, the daily cap, the quiet window, where its items link to, whether a quiet incident gets a closed version, and how services route to projects, by their own names when it says nothing. */
export interface IncidentOptions {
  readonly source: string;
  readonly name: string;
  readonly minSeverity: Severity;
  readonly dailyCap: number;
  readonly windowMinutes: number;
  readonly log?: Logger | undefined;
  readonly link?: string | undefined;
  readonly resolve?: boolean | undefined;
  readonly placement?: Placement | undefined;
}

const readLimit = 1000;

const openLimit = 12;

const sampleLimit = 3;

/** The longest job or service name an open incident keeps for its resolved title. */
const subjectLength = 60;

const Open = z.tuple(
  [z.string().regex(/^[0-9a-f]{16}$/), z.int().min(0), z.int().min(0), z.int().min(1)],
  z.string().min(1).max(subjectLength),
);

const Position = z.strictObject({
  cursor: logCursor.nullable(),
  day: z.iso.date().nullable(),
  raised: z.int().min(0),
  open: z.array(Open).max(openLimit),
});

type Position = z.output<typeof Position>;

/** An open incident: when it opened, when its kind was last seen, how often, and the job or service its title names, unknown for one a release before names were kept opened. */
interface Window {
  opened: number;
  last: number;
  count: number;
  readonly subject?: string;
}

/** The lines of one incident read in this poll, and the newest of them, which says where and on which build it was last seen. */
interface Touched {
  readonly kind: string;
  readonly key: string;
  readonly window: Window;
  readonly samples: LogEntry[];
  top: Severity;
  newest: LogEntry;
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
    window = { opened: at, last: at, count: 1, subject: subjectOf(entry) };
    tally.open.set(kind, window);
  }
  if (window === undefined) return;
  const key = `${kind}-${window.opened}`;
  const touched = tally.touched.get(key) ?? {
    kind,
    key,
    window,
    samples: [],
    top: entry.severity,
    newest: entry,
  };
  if (touched.samples.length < sampleLimit) touched.samples.push(entry);
  if (!atLeast(touched.top, entry.severity)) touched.top = entry.severity;
  if (Date.parse(entry.timestamp) >= Date.parse(touched.newest.timestamp)) touched.newest = entry;
  tally.touched.set(key, touched);
}

/**
 * Names the job or service an incident's title names: the one its line's field names, else the service that wrote it.
 * @param entry The line.
 * @returns The name, capped.
 */
function subjectOf(entry: LogEntry): string {
  return Array.from(headline(entry.text).subject ?? entry.service)
    .slice(0, subjectLength)
    .join('');
}

/**
 * Titles an incident for people, as `Cloud Logging · nightly_sync: Container exited with code 1`, never with its fingerprint, an id or a placeholder.
 * @param text The incident's first log line.
 * @param service The service that wrote it.
 * @param name The name people know the source by.
 * @returns The title.
 */
function titleOf(text: string, service: string, name: string): string {
  const { subject, what } = headline(text);
  return `${name} · ${subject ?? service}: ${what === '' ? 'an error was logged' : what}`;
}

/**
 * Builds an incident's routing labels: the project its service maps to, case aside, else the service's own whole name, then the default project.
 * @param service The service.
 * @param placement The map of services to projects and the default project, if any.
 * @returns The labels.
 */
function serviceLabels(service: string, placement: Placement = { places: {} }): readonly string[] {
  const name = service.trim().toLowerCase();
  const [, project = service.trim()] =
    Object.entries(placement.places).find(([place]) => place.trim().toLowerCase() === name) ?? [];
  return [`${projectLabel}${project}`, ...placeLabels([], placement)];
}

/**
 * Builds the feed item of one incident: its kind and opening time as id, its kind as fingerprint, its last sighting as version and as when it was seen, its first sighting and how many lines it holds, the environment and build commit of its newest line when that line names them, the commit as a sighting only when it is a full id, the routing labels of the service that wrote it, and every log text untrusted and fenced.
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
  const { environment, commit } = touched.newest;
  const lines = [
    `Log incident from ${options.source}, service ${service}, severity ${touched.top}.`,
    `Seen ${count} times from ${iso(opened)} to ${iso(last)}.`,
    ...(options.link === undefined ? [] : [`[Open in ${options.name}](${options.link})`]),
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
    title: untrusted(titleOf(first?.text ?? '', service, options.name)),
    body: untrusted(lines.join('\n')),
    labels: ['incident', touched.top, ...serviceLabels(service, options.placement)],
    url: options.link ?? '',
    state: 'open',
    fingerprint: touched.kind,
    seenAt: iso(last),
    firstSeenAt: iso(opened),
    seenCount: count,
    ...(environment === undefined ? {} : { environment }),
    ...(commit === undefined ? {} : { commit }),
    ...(commit !== undefined && fullCommit.test(commit) ? { seenCommit: commit } : {}),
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
      title: untrusted(
        `${options.name} · ${window.subject === undefined ? 'incident' : `${window.subject}:`} resolved`,
      ),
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
    .map(([kind, window]) => [
      kind,
      window.opened,
      window.last,
      window.count,
      ...(window.subject === undefined ? [] : [window.subject]),
    ]);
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
  const at = savedPosition(Position, position, { cursor: null, day: null, raised: 0, open: [] });
  const read = await sweep(source, options, at.cursor, signal);
  if (!read.ok) return read;
  const open = new Map(
    at.open.map(([kind, opened, last, count, subject]) => [
      kind,
      { opened, last, count, ...(subject === undefined ? {} : { subject }) },
    ]),
  );
  const tally: Tally = { ...at, dropped: 0, open, touched: new Map() };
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
