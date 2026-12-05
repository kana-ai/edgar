import { fromThrowing, untrusted, type LogEntry, type Severity } from '@edgar/core';
import { z } from 'zod';

/** The shape of a Google timestamp, which Edgar keeps as written for the cursor. */
export const stampShape = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

/** The shape of an insert id Edgar keeps in its cursor. */
export const insertShape = /^[A-Za-z0-9._:-]{1,128}$/;

/** One entry of an entries:list answer, with the fields Edgar reads. */
export const CloudEntry = z.object({
  logName: z.string().max(512).optional(),
  resource: z
    .object({ type: z.string().max(100), labels: z.record(z.string(), z.string()).optional() })
    .optional(),
  timestamp: z.string().regex(stampShape),
  severity: z.string().max(20).optional(),
  insertId: z.string().regex(insertShape),
  textPayload: z.string().optional(),
  jsonPayload: z.record(z.string(), z.unknown()).optional(),
  protoPayload: z.record(z.string(), z.unknown()).optional(),
  labels: z.record(z.string(), z.string()).optional(),
});

/** One entry of an entries:list answer. */
export type CloudEntry = z.output<typeof CloudEntry>;

const severities: ReadonlyMap<string, Severity> = new Map(
  Object.entries({
    DEFAULT: 'debug',
    DEBUG: 'debug',
    INFO: 'info',
    NOTICE: 'info',
    WARNING: 'warning',
    ERROR: 'error',
    CRITICAL: 'critical',
    ALERT: 'critical',
    EMERGENCY: 'critical',
  } as const satisfies Record<string, Severity>),
);

/** The Google severity name of each Edgar severity, for a filter. */
export const googleSeverity = {
  debug: 'DEBUG',
  info: 'INFO',
  warning: 'WARNING',
  error: 'ERROR',
  critical: 'CRITICAL',
} as const satisfies Record<Severity, string>;

const Audit = z.object({
  methodName: z.string().max(500).optional(),
  resourceName: z.string().max(1000).optional(),
  status: z.object({ message: z.string().max(4000).optional() }).optional(),
});

const serviceLabels = ['service_name', 'module_id', 'function_name', 'container_name', 'job_name'];

const environmentLabels = ['namespace_name', 'location'];

const commitLabels = ['commit-sha', 'k8s-pod/commit-sha'];

const fullCommit = /^[0-9a-f]{40}$/;

const shortCommit = /^[0-9a-f]{7,40}$/;

/**
 * Counts the matches of a regular expression's capture groups plus the whole match, or tells that it does not compile.
 * @param pattern The expression.
 * @returns One more than its number of capture groups, or undefined when it does not compile.
 */
function slotsOf(pattern: string): number | undefined {
  const counted = fromThrowing(
    () => {
      new RegExp(pattern, 'u');
      return new RegExp(`(?:${pattern})|`, 'u').exec('')?.length;
    },
    () => undefined,
  );
  return counted.ok ? counted.value : undefined;
}

/**
 * Finds where a character class that starts at an index ends.
 * @param pattern The expression.
 * @param at The index of its `[`.
 * @returns The index of its closing `]`, or the expression's length.
 */
function classEnd(pattern: string, at: number): number {
  let end = at + 1;
  while (end < pattern.length && pattern[end] !== ']') end += pattern[end] === '\\' ? 2 : 1;
  return end;
}

/** The most times a bounded repeat may repeat before it counts as open-ended, since a few large bounded repeats in a row backtrack as badly as open-ended ones. */
const repeatLimit = 64;

/** The most ways the repeats of a pattern may split a text between them, multiplied together, an open-ended repeat counting as `repeatLimit`: two bounded repeats of up to 128 between them, or one open-ended repeat and bounded ones of up to 128; past it, a crafted 8 KB text takes seconds or more. */
const choicesLimit = 8192;

/**
 * Counts the ways the quantifier at an index can repeat what it follows: none when no quantifier starts there, Infinity for an open-ended one or one above `repeatLimit`, else its upper bound less its lower bound plus one, and 2 for a `?` that is not a lazy mark or a group's opening.
 * @param pattern The expression.
 * @param at The index.
 * @returns The count.
 */
function choicesOf(pattern: string, at: number): number {
  const char = pattern[at];
  if (char === '*' || char === '+') return Infinity;
  if (char === '?') return /[(*+?}]/u.test(pattern[at - 1] ?? '(') ? 0 : 2;
  const [, least, comma, most] = /^\{(\d+)(,?)(\d*)\}/u.exec(pattern.slice(at)) ?? [];
  if (least === undefined) return 0;
  const upper = comma === '' ? least : most;
  if (upper === undefined || upper === '' || Number(upper) > repeatLimit) return Infinity;
  return Number(upper) - Number(least) + 1;
}

/**
 * Tells whether a regular expression can take time that grows faster than its text: a backreference, a repeated group that holds a repeat or an alternation, more than one open-ended repeat, where a repeat of more than `repeatLimit` counts as open-ended, or repeats that split a text more than `choicesLimit` ways.
 * @param pattern The expression.
 * @returns True when it can.
 */
function slow(pattern: string): boolean {
  if (/\\[1-9]|\\k</u.test(pattern)) return true;
  const outer: boolean[] = [];
  let branches = false;
  let closed = false;
  let open = 0;
  let choices = 1;
  for (let at = 0; at < pattern.length; at += 1) {
    const char = pattern[at];
    const repeat = char === '*' || char === '+' || char === '{';
    if (repeat && closed) return true;
    closed = false;
    const counted = choicesOf(pattern, at);
    if (counted === Infinity) open += 1;
    if (counted > 1) choices *= Math.min(counted, repeatLimit);
    if (char === '\\') at += 1;
    else if (char === '[') at = classEnd(pattern, at);
    else if (char === '(') {
      outer.push(branches);
      branches = false;
    } else if (char === ')') {
      closed = branches;
      branches = (outer.pop() ?? false) || closed;
    } else if (repeat || char === '|') branches = true;
  }
  return open > 1 || choices > choicesLimit;
}

/** The `commitPattern` option: a regular expression with one capture group around the commit id an entry's text names, such as `git: ([0-9a-f]{7,40})`; one whose time can grow faster than its text is refused, since it runs on every entry. */
export const commitPattern = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (pattern) => slotsOf(pattern) === 2,
    'write a regular expression with exactly one capture group around the commit id, such as git: ([0-9a-f]{7,40})',
  )
  .refine(
    (pattern) => !slow(pattern),
    'write a regular expression with no backreference, no repeated group holding a repeat or an |, at most one open-ended repeat (*, +, {n,} or a bound above 64), and repeats that together allow at most 8192 splits, an open-ended one counting as 64, such as git: ([0-9a-f]{7,40})',
  );

/** How much of an entry's text, from its start and from its end, the commit pattern reads, so a huge entry costs no more than a small one. */
const searchedChars = 4096;

/**
 * Clips an entry's text to its first and last `searchedChars` characters, where a log line names its build.
 * @param text The entry's text.
 * @returns The clipped text.
 */
function searchedOf(text: string): string {
  if (text.length <= searchedChars * 2) return text;
  return `${text.slice(0, searchedChars)}\n${text.slice(-searchedChars)}`;
}

/**
 * Reads where an entry ran and on which build: its Kubernetes namespace, else its location, and a full commit id from a `commit-sha` label, else the commit id of 7 to 40 hex digits the workspace's pattern finds in the first or last 4 KB of its text.
 * @param entry The entry.
 * @param text The entry's text.
 * @param pattern The compiled `commitPattern`, if the workspace set one.
 * @returns The environment and the commit, each left out when the entry does not carry it.
 */
function seenOf(
  entry: CloudEntry,
  text: string,
  pattern: RegExp | undefined,
): Pick<LogEntry, 'environment' | 'commit'> {
  const resource = entry.resource?.labels ?? {};
  const environment = environmentLabels
    .map((label) => resource[label])
    .find((value) => value !== undefined && value !== '');
  const named = pattern?.exec(searchedOf(text))?.[1]?.toLowerCase();
  const commit =
    commitLabels
      .map((label) => entry.labels?.[label])
      .find((value) => value !== undefined && fullCommit.test(value)) ??
    (named !== undefined && shortCommit.test(named) ? named : undefined);
  return {
    ...(environment === undefined ? {} : { environment }),
    ...(commit === undefined ? {} : { commit }),
  };
}

/**
 * Reads the text of an entry: its text payload, the message of its JSON payload, a summary of an audit payload, or its JSON payload as JSON.
 * @param entry The entry.
 * @returns The text.
 */
function textOf(entry: CloudEntry): string {
  if (entry.textPayload !== undefined) return entry.textPayload;
  const message = entry.jsonPayload?.['message'] ?? entry.jsonPayload?.['msg'];
  if (typeof message === 'string') return message;
  if (entry.jsonPayload !== undefined) return JSON.stringify(entry.jsonPayload);
  const audit = Audit.safeParse(entry.protoPayload);
  if (!audit.success) return '';
  const { methodName, resourceName, status } = audit.data;
  return [methodName, resourceName, status?.message].filter((part) => part !== undefined).join(' ');
}

/**
 * Turns an entries:list entry into a log entry, with its text untrusted.
 * @param entry The entry.
 * @param pattern The compiled `commitPattern`, if the workspace set one.
 * @returns The log entry; an unknown severity reads as info.
 */
export function logEntryOf(entry: CloudEntry, pattern?: RegExp): LogEntry {
  const labels = entry.resource?.labels ?? {};
  const named = serviceLabels.map((label) => labels[label]).find((value) => value !== undefined);
  const text = textOf(entry);
  return {
    source: 'google-cloud-logging',
    service: named ?? entry.resource?.type ?? 'unknown',
    timestamp: new Date(Date.parse(entry.timestamp)).toISOString(),
    severity: severities.get(entry.severity ?? 'DEFAULT') ?? 'info',
    text: untrusted(text),
    labels: {
      ...entry.labels,
      resource: entry.resource?.type ?? 'unknown',
      insertId: entry.insertId,
    },
    ...seenOf(entry, text, pattern),
  };
}
