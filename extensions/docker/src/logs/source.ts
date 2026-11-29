import {
  atLeast,
  err,
  logCursor,
  ok,
  problem,
  untrusted,
  type Gap,
  type LogCursor,
  type LogEntry,
  type LogPage,
  type LogQuery,
  type LogSource,
  type ProviderError,
  type Result,
} from '@edgar/core';
import {
  get,
  listContainers,
  maximumContainers,
  type Container,
  type DockerFetch,
} from '../client/engine';
import { notSent, type Call } from '../client/mapping';
import { errors } from '../error';
import { isMultiplexed, linesOf, type RawLine } from './frames';
import { levelOf } from './level';

/** What the Docker log source reads: the socket and which containers. */
export interface DockerOptions {
  readonly socket: string;
  readonly containers?:
    | { readonly names: readonly string[] }
    | { readonly label: string }
    | undefined;
}

/** What one container read gave: its lines, what it skipped, its last timestamp, the bytes and whether it caught up. */
interface ContainerRead {
  readonly entries: readonly LogEntry[];
  readonly gaps: readonly Gap[];
  readonly last: string | undefined;
  readonly bytes: number;
  readonly complete: boolean;
}

const cursorShape = /^[0-9a-f]{12}=\d{1,12}\.\d{9}(,[0-9a-f]{12}=\d{1,12}\.\d{9}){0,19}$/;

const timestamped = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?Z (.*)$/;

/**
 * Turns an ISO time into the unix seconds with nine decimals that Docker's since and until take.
 * @param iso The time.
 * @returns The stamp, or undefined when the time does not parse.
 */
function stampOfIso(iso: string): string | undefined {
  const milliseconds = Date.parse(iso);
  if (!Number.isFinite(milliseconds)) return undefined;
  const fraction = String(milliseconds % 1000).padStart(3, '0');
  return `${Math.floor(milliseconds / 1000)}.${fraction}000000`;
}

/**
 * Tells whether one stamp is after another.
 * @param left A stamp.
 * @param right Another stamp.
 * @returns True when left is later.
 */
function later(left: string, right: string): boolean {
  const [leftSeconds = '', leftNanos = ''] = left.split('.');
  const [rightSeconds = '', rightNanos = ''] = right.split('.');
  if (leftSeconds !== rightSeconds) return Number(leftSeconds) > Number(rightSeconds);
  return leftNanos > rightNanos;
}

/**
 * Parses a saved cursor into the last timestamp read per container.
 * @param cursor The cursor; none starts from the newest lines.
 * @param call The call, for the problem.
 * @returns The stamps by container id, or `error_docker_cursor_invalid`, never sent.
 */
function readCursor(
  cursor: LogCursor | null | undefined,
  call: Call,
): Result<Map<string, string>, ProviderError> {
  if (cursor === null || cursor === undefined) return ok(new Map());
  if (!cursorShape.test(cursor))
    return err(notSent(problem(errors, 'error_docker_cursor_invalid'), call));
  return ok(new Map(cursor.split(',').map((part) => [part.slice(0, 12), part.slice(13)])));
}

/**
 * Turns one raw line into a log entry and its stamp.
 * @param raw The line with its Docker timestamp.
 * @param container The container it came from.
 * @returns The entry and stamp, or undefined when the line has no timestamp.
 */
function entryOf(
  raw: RawLine,
  container: Container,
): { readonly entry: LogEntry; readonly stamp: string } | undefined {
  const match = timestamped.exec(raw.text);
  if (match === null) return undefined;
  const [, seconds = '', fraction = '', text = ''] = match;
  const at = Date.parse(`${seconds}Z`) / 1000;
  const nanos = fraction.slice(1).padEnd(9, '0');
  const milliseconds = nanos.slice(0, 3);
  return {
    stamp: `${at}.${nanos}`,
    entry: {
      source: 'docker',
      service: container.service,
      timestamp: `${seconds}.${milliseconds}Z`,
      severity: levelOf(text, raw.stream),
      text: untrusted(text),
      labels: { container: container.name, stream: raw.stream },
      ...(container.commit === undefined ? {} : { commit: container.commit }),
    },
  };
}

/**
 * Keeps the lines after the saved stamp, up to the line bound, that pass the severity floor and the text filter.
 * @param lines The raw lines.
 * @param container The container.
 * @param since The saved stamp, if any.
 * @param bound The most lines to take.
 * @param query The severity floor and the filter.
 * @returns The entries, the last stamp taken, whether the bound stopped it, and how many lines had no timestamp.
 */
function select(
  lines: readonly RawLine[],
  container: Container,
  since: string | undefined,
  bound: number,
  query: LogQuery,
) {
  const entries: LogEntry[] = [];
  const needle = query.filter?.toLowerCase();
  let [last, taken, unreadable, full] = [since, 0, 0, false];
  for (const raw of lines) {
    const parsed = entryOf(raw, container);
    if (parsed === undefined) unreadable += 1;
    if (parsed === undefined || (since !== undefined && !later(parsed.stamp, since))) continue;
    if (taken >= bound) {
      full = true;
      break;
    }
    [taken, last] = [taken + 1, parsed.stamp];
    const { entry } = parsed;
    if (query.minSeverity !== undefined && !atLeast(entry.severity, query.minSeverity)) continue;
    if (needle === undefined || entry.text.toLowerCase().includes(needle)) entries.push(entry);
  }
  return { entries, last, full, unreadable };
}

/**
 * Reads the lines of one container after its saved stamp, within a byte budget and a line bound; a container that went away is a gap, not a failure.
 * @param fetcher The Docker fetcher.
 * @param call The call's facts.
 * @param container The container.
 * @param since The saved stamp; none reads the newest lines up to the bound.
 * @param bounds The byte budget and line bound.
 * @param query The query.
 * @returns What the container gave, or the classified failure.
 */
async function readContainer(
  fetcher: DockerFetch,
  call: Call,
  container: Container,
  since: string | undefined,
  bounds: { readonly bytes: number; readonly lines: number },
  query: LogQuery,
): Promise<Result<ContainerRead, ProviderError>> {
  const until = query.until === undefined ? undefined : stampOfIso(query.until);
  const path = `/containers/${container.id}/logs?stdout=1&stderr=1&timestamps=1${since === undefined ? `&tail=${bounds.lines}` : `&since=${since}`}${until === undefined ? '' : `&until=${until}`}`;
  const answer = await get(
    fetcher,
    { ...call, target: container.name },
    path,
    bounds.bytes,
    query.signal,
  );
  if (!answer.ok) return answer;
  const { status, headers, bytes, cut } = answer.value;
  const where = `container ${container.name}`;
  if (status === 404)
    return ok({
      entries: [],
      gaps: [{ where, reason: 'gone' }],
      last: undefined,
      bytes: bytes.length,
      complete: true,
    });
  const lines = linesOf(bytes, isMultiplexed(headers.get('content-type'), bytes), cut);
  const picked = select(lines, container, since, bounds.lines, query);
  const gaps: Gap[] = picked.unreadable > 0 ? [{ where, reason: 'unreadable' }] : [];
  if (cut && lines.length === 0) gaps.push({ where, reason: 'byte_limit' });
  return ok({
    entries: picked.entries,
    gaps,
    last: picked.last,
    bytes: bytes.length,
    complete: !cut && !picked.full,
  });
}

/**
 * Reads the matching containers, splitting the byte budget and the line limit evenly so one loud container cannot starve the rest.
 * @param fetcher The Docker fetcher.
 * @param options The socket and the containers filter.
 * @param query The query.
 * @returns The page, or the classified failure.
 */
async function readLogs(
  fetcher: DockerFetch,
  options: DockerOptions,
  query: LogQuery,
): Promise<Result<LogPage, ProviderError>> {
  const call: Call = { operation: 'logs.read', target: undefined, socket: options.socket };
  const saved = readCursor(query.cursor, call);
  if (!saved.ok) return saved;
  const listed = await listContainers(fetcher, options.socket, options.containers, query.signal);
  if (!listed.ok) return listed;
  const picked = listed.value.slice(0, maximumContainers);
  const extra = listed.value.length - picked.length;
  const gaps: Gap[] =
    extra > 0 ? [{ where: `${extra} more containers`, reason: 'source_limit' }] : [];
  const share = Math.max(1, picked.length);
  const bounds = {
    bytes: Math.floor(query.maxBytes / share),
    lines: Math.max(1, Math.ceil(query.limit / share)),
  };
  const entries: LogEntry[] = [];
  const next: string[] = [];
  let [bytes, complete] = [0, true];
  for (const container of picked) {
    const since =
      saved.value.get(container.id) ??
      (query.since === undefined ? undefined : stampOfIso(query.since));
    const read = await readContainer(fetcher, call, container, since, bounds, query);
    if (!read.ok) return read;
    entries.push(...read.value.entries);
    gaps.push(...read.value.gaps);
    [bytes, complete] = [bytes + read.value.bytes, complete && read.value.complete];
    if (read.value.last !== undefined) next.push(`${container.id}=${read.value.last}`);
  }
  const cursor = next.length === 0 ? (query.cursor ?? null) : logCursor.parse(next.join(','));
  return ok({ entries, gaps, cursor, bytes, complete });
}

/**
 * Builds the Docker log source over a fetcher that reaches the read-only proxy.
 * @param options The socket and the containers filter.
 * @param fetcher The Docker fetcher; `unixFetch(options.socket)` outside tests.
 * @returns The log source.
 */
export function dockerSource(options: DockerOptions, fetcher: DockerFetch): LogSource {
  return { read: (query) => readLogs(fetcher, options, query) };
}
