import {
  err,
  ok,
  untrusted,
  type Fetcher,
  type ProviderError,
  type Result,
  type Secret,
  type ToolDefinition,
  type UntrustedText,
} from '@edgar/core';
import { z } from 'zod';
import { tokenSource, type TokenSource } from '../auth/token';
import { logEntryOf, type CloudEntry } from './entry';
import { page, type CloudContext, type CloudOptions } from './source';

/** What the log search reads of its mount: the project and its standing filter, the service account key and the fetcher. */
export interface SearchContext {
  readonly options: CloudOptions;
  readonly environment: { readonly GOOGLE_APPLICATION_CREDENTIALS_JSON: Secret };
  readonly fetch: Fetcher;
}

/** One entry the search found, kept small: when, how serious, where it ran, its log, and its text trimmed and untrusted. */
interface Found {
  readonly time: string;
  readonly severity: string;
  readonly resource: string;
  readonly service: string;
  readonly logName: string;
  readonly text: UntrustedText;
}

/** What a search answers: the entries found, newest first, or why it found nothing, so a session reads it and goes on. */
type SearchAnswer =
  | {
      readonly status: 'found';
      readonly start: string;
      readonly end: string;
      readonly entries: readonly Found[];
      readonly complete: boolean;
      readonly notes: readonly string[];
    }
  | { readonly status: 'rate_limited' | 'unavailable' | 'invalid'; readonly message: string };

/** The time window of a search, in milliseconds, and what was moved to keep it in bounds. */
interface Window {
  readonly start: number;
  readonly end: number;
  readonly notes: readonly string[];
}

const hourMilliseconds = 3_600_000;

/** How far back a search reaches. */
const reachMilliseconds = 7 * 24 * hourMilliseconds;

/** The window of a search that names no start. */
const defaultMilliseconds = 24 * hourMilliseconds;

/** The entries a search answers when it names no limit, and the most it ever answers. */
const [defaultLimit, entryLimit] = [50, 200];

/** The most characters of one entry's text a search answers. */
const textChars = 1000;

/** The most bytes of entries one answer holds, below the 32 KB a session's desk passes on, so the answer says itself what it left out. */
const answerBytes = 24_576;

/** The most pages one search reads, and the bytes of Google's answers it reads in all. Google answers empty pages with a next page while it still scans, so the bound is generous. */
const [pageLimit, readBytes] = [20, 4_000_000];

/** How long one search reads before it answers what it has, below the desk's 20 seconds for one call. */
const searchMilliseconds = 15_000;

/** What an answer with no entries says, so a session never reads it as nothing having happened. */
const emptyNote =
  "No entries is not proof nothing was logged: the search covers only this mount's project, its standing filter and the window. Widen the window or change the text before you rely on it.";

const stamp = z.iso.datetime({ offset: true });

const Input = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[^\p{Cc}]*$/u, 'use text without control characters')
    .describe(
      'Text to find anywhere in an entry, such as "connection reset by peer". It is matched as whole words through the log index, then as one quoted string, never as a filter.',
    ),
  start: stamp
    .optional()
    .describe(
      'The start of the window, an ISO time. Default: 24 hours before the end. At most 7 days back.',
    ),
  end: stamp.optional().describe('The end of the window, an ISO time. Default and latest: now.'),
  resourceType: z
    .string()
    .regex(/^[a-z][a-z0-9_.]{0,99}$/, 'use a resource type, such as k8s_container')
    .optional()
    .describe('Only entries of this resource type, such as cloud_run_revision or k8s_container.'),
  logName: z
    .string()
    .regex(/^[A-Za-z0-9_./-]{1,512}$/, 'use a log id, such as run.googleapis.com/stderr')
    .optional()
    .describe('Only entries of this log, by its id, such as run.googleapis.com/stderr or stdout.'),
  limit: z
    .int()
    .min(1)
    .optional()
    .describe(`The most entries to answer. Default ${defaultLimit}, at most ${entryLimit}.`),
});

type Input = z.output<typeof Input>;

/**
 * Writes text as a Logging query language string literal: in double quotes, with each backslash and double quote escaped, so it cannot end the string and add an operator.
 * @param text The text, with no control character.
 * @returns The literal.
 */
export function literalOf(text: string): string {
  return `"${text.replace(/[\\"]/g, '\\$&')}"`;
}

/**
 * Reads the window of a search: the end defaults to now and never passes it, the start defaults to 24 hours before the end and never reaches more than 7 days back.
 * @param input The search.
 * @param now The time now, in milliseconds.
 * @returns The window and a note for each bound moved, or why it is empty.
 */
export function windowOf(input: Pick<Input, 'start' | 'end'>, now: number): Result<Window, string> {
  const notes: string[] = [];
  let end = input.end === undefined ? now : Date.parse(input.end);
  if (end > now) {
    end = now;
    notes.push('The end was moved to now: a search cannot reach the future.');
  }
  let start = input.start === undefined ? end - defaultMilliseconds : Date.parse(input.start);
  if (start < now - reachMilliseconds) {
    start = now - reachMilliseconds;
    notes.push(
      `The start was moved to ${new Date(start).toISOString()}: a search reaches 7 days back at most.`,
    );
  }
  if (start >= end)
    return err('The start must be before the end, and the end within the last 7 days.');
  return ok({ start, end, notes });
}

/**
 * Builds the Logging filter of a search: the mount's standing filter, the text as an indexed SEARCH() of its words and as one string literal, the resource type, the log, and the window. Without SEARCH(), Google scans every line of the window, which takes minutes over a few days.
 * @param options The project and its standing filter.
 * @param input The search.
 * @param window The window.
 * @returns The filter.
 */
export function searchFilter(
  options: CloudOptions,
  input: Pick<Input, 'text' | 'resourceType' | 'logName'>,
  window: Pick<Window, 'start' | 'end'>,
): string {
  const log = input.logName === undefined ? undefined : encodeURIComponent(input.logName);
  return [
    options.filter === undefined ? undefined : `(${options.filter})`,
    `SEARCH(${literalOf(input.text)})`,
    literalOf(input.text),
    input.resourceType === undefined
      ? undefined
      : `resource.type = ${literalOf(input.resourceType)}`,
    log === undefined
      ? undefined
      : `logName = ${literalOf(`projects/${options.projectId}/logs/${log}`)}`,
    `timestamp >= ${literalOf(new Date(window.start).toISOString())}`,
    `timestamp <= ${literalOf(new Date(window.end).toISOString())}`,
  ]
    .filter((part) => part !== undefined)
    .join(' AND ');
}

/**
 * Keeps an entry small: its time, Google severity, resource type, service, log id as the `logName` input takes it, and at most 1000 characters of its text, untrusted.
 * @param entry The entry.
 * @returns The small entry.
 */
function foundOf(entry: CloudEntry): Found {
  const read = logEntryOf(entry);
  const text =
    read.text.length > textChars ? `${read.text.slice(0, textChars)} [trimmed]` : read.text;
  return {
    time: read.timestamp,
    severity: entry.severity ?? 'DEFAULT',
    resource: entry.resource?.type ?? 'unknown',
    service: read.service,
    logName: (entry.logName ?? '').replace(/^projects\/[^/]+\/logs\//, '').replace(/%2F/gi, '/'),
    text: untrusted(text),
  };
}

/**
 * Keeps the newest entries that fit in a byte budget, by the size of each as JSON.
 * @param entries The entries, newest first.
 * @param maxBytes The budget.
 * @returns The small entries kept, and whether the budget left some out.
 */
export function shapeOf(
  entries: readonly CloudEntry[],
  maxBytes: number,
): { readonly found: readonly Found[]; readonly cut: boolean } {
  const found: Found[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const small = foundOf(entry);
    const size = Buffer.byteLength(JSON.stringify(small));
    if (bytes + size > maxBytes) return { found, cut: true };
    found.push(small);
    bytes += size;
  }
  return { found, cut: false };
}

/** What the pages of one search gave: the entries, newest first, the ones that did not parse, whether Google had more to give, whether its answer was too big to read, and whether the search ran out of time. */
interface Read {
  readonly entries: readonly CloudEntry[];
  readonly unreadable: number;
  readonly more: boolean;
  readonly cut: boolean;
  readonly stopped: boolean;
}

/**
 * Reads pages, newest first, until the limit, the page bound, the byte budget, the last page, or the deadline, when it keeps what it read.
 * @param context The fetcher, the tokens and the project.
 * @param body The request body.
 * @param limit The most entries to read.
 * @param signal Cancels the call.
 * @param deadline Ends the search with what it read.
 * @returns The entries read, or the classified failure.
 */
async function readNewest(
  context: CloudContext,
  body: Readonly<Record<string, unknown>>,
  limit: number,
  signal: AbortSignal,
  deadline: AbortSignal,
): Promise<Result<Read, ProviderError>> {
  const either = AbortSignal.any([signal, deadline]);
  const entries: CloudEntry[] = [];
  let token: string | undefined;
  let [bytes, unreadable, pages, more] = [0, 0, 0, true];
  while (more && entries.length < limit && pages < pageLimit) {
    const read = await page(context, body, token, readBytes - bytes, either);
    if (!read.ok && deadline.aborted && !signal.aborted)
      return ok({ entries, unreadable, more: true, cut: false, stopped: true });
    if (!read.ok) return read;
    if (read.value.cut) return ok({ entries, unreadable, more: true, cut: true, stopped: false });
    [bytes, pages] = [bytes + read.value.bytes, pages + 1];
    entries.push(...read.value.read);
    unreadable += read.value.unreadable;
    [token, more] = [read.value.next, read.value.next !== undefined];
  }
  return ok({
    entries: entries.slice(0, limit),
    unreadable,
    more: more || entries.length > limit,
    cut: false,
    stopped: false,
  });
}

/**
 * Turns a failed search into what the session reads: a rate limit, a key Google refuses, or a filter Google refused; any other failure stays a failure.
 * @param failure The failure.
 * @returns The answer, or the failure.
 */
function answerOf(failure: ProviderError): Result<SearchAnswer, ProviderError> {
  switch (failure.code) {
    case 'error_google_logging_rate_limited':
      return ok({
        status: 'rate_limited',
        message: 'Google rate limited the search. Try again in a minute.',
      });
    case 'error_google_logging_unauthenticated':
    case 'error_google_logging_denied':
      return ok({
        status: 'unavailable',
        message:
          "Log search is unavailable: Google refused this mount's service account. Read the logs another way.",
      });
    case 'error_google_logging_invalid':
      return ok({ status: 'invalid', message: `Google refused the search. ${failure.message}` });
    default:
      return err(failure);
  }
}

/**
 * Lists what a search left out or moved, so a session never reads a partial answer as the whole.
 * @param window The window and its notes.
 * @param limit The limit asked, if any.
 * @param read What the pages gave.
 * @param shaped The entries kept within the byte budget.
 * @returns The notes.
 */
function notesOf(
  window: Window,
  limit: number | undefined,
  read: Read,
  shaped: ReturnType<typeof shapeOf>,
): readonly string[] {
  return [
    ...window.notes,
    ...(limit !== undefined && limit > entryLimit
      ? [`The limit was lowered to ${entryLimit}, the most one search answers.`]
      : []),
    ...(read.cut
      ? ["Google's answer was too big to read whole; narrow the window or lower the limit."]
      : []),
    ...(shaped.cut
      ? [
          `Only the newest ${shaped.found.length} entries fit in ${answerBytes} bytes; narrow the window or the text to see older ones.`,
        ]
      : []),
    ...(read.stopped
      ? [
          'The search ran out of time before Google finished scanning the window. Narrow the window, or add resourceType or logName, to search the rest.',
        ]
      : []),
    ...(read.more && !read.stopped && !shaped.cut
      ? [
          read.entries.length < Math.min(limit ?? defaultLimit, entryLimit)
            ? `Google had not finished scanning the window after ${pageLimit} pages. Narrow the window, or add resourceType or logName, to search the rest.`
            : 'More entries match than this answer holds; narrow the window or raise the limit.',
        ]
      : []),
    ...(read.unreadable > 0
      ? [`${read.unreadable} entries could not be read and are left out.`]
      : []),
    ...(shaped.found.length === 0 ? [emptyNote] : []),
  ];
}

/**
 * Searches the mount's project for entries that hold a text within a window, newest first.
 * @param context The mount, with its token source.
 * @param input The search.
 * @param window The window.
 * @param signal Cancels the call.
 * @param milliseconds How long the search reads before it answers what it has.
 * @returns The answer, or a failure no answer covers.
 */
async function searched(
  context: CloudContext,
  input: Input,
  window: Window,
  signal: AbortSignal,
  milliseconds: number,
): Promise<Result<SearchAnswer, ProviderError>> {
  const limit = Math.min(input.limit ?? defaultLimit, entryLimit);
  const body = {
    resourceNames: [`projects/${context.options.projectId}`],
    filter: searchFilter(context.options, input, window),
    orderBy: 'timestamp desc',
    pageSize: limit,
  };
  const read = await readNewest(context, body, limit, signal, AbortSignal.timeout(milliseconds));
  if (!read.ok) return answerOf(read.error);
  const shaped = shapeOf(read.value.entries, answerBytes);
  return ok({
    status: 'found',
    start: new Date(window.start).toISOString(),
    end: new Date(window.end).toISOString(),
    entries: shaped.found,
    complete: !read.value.more && !read.value.cut && !shaped.cut && read.value.unreadable === 0,
    notes: notesOf(window, input.limit, read.value, shaped),
  });
}

/**
 * Builds the read-only tool that searches the mount's project for log entries that hold a text, within a window of at most 7 days back, newest first, with each entry's text untrusted.
 * @param now The clock, in milliseconds.
 * @param milliseconds How long one search reads before it answers what it has.
 * @returns The tool.
 */
export function searchLogs(
  now: () => number = Date.now,
  milliseconds = searchMilliseconds,
): ToolDefinition<SearchContext> {
  const tokens = new WeakMap<SearchContext, TokenSource>();
  return {
    name: 'search',
    description: `Searches this mount's Google Cloud project for log entries that hold a text, within a window of at most 7 days back (default: the last 24 hours), and answers at most ${entryLimit} entries, newest first, each with its time, severity, resource, service, log and text. Search for whole words, since words are looked up in the log index. A search reads for ${searchMilliseconds / 1000} seconds at most; once an entry shows the log or resource you want, narrow with logName or resourceType.`,
    reads: true,
    input: Input,
    run: async (input, context, call) => {
      const parsed = Input.safeParse(input);
      if (!parsed.success)
        return ok({
          status: 'invalid',
          message: 'Search with text of 1 to 500 characters and ISO times.',
        });
      const window = windowOf(parsed.data, now());
      if (!window.ok) return ok({ status: 'invalid', message: window.error });
      const source =
        tokens.get(context) ??
        tokenSource(context.environment.GOOGLE_APPLICATION_CREDENTIALS_JSON, context.fetch, now);
      tokens.set(context, source);
      const cloud = { options: context.options, fetch: context.fetch, tokens: source, now };
      return searched(cloud, parsed.data, window.value, call.signal, milliseconds);
    },
  };
}
