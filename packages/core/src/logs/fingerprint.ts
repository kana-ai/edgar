import { createHash } from 'node:crypto';
import type { LogEntry } from './entry';

const longest = 300;

const placeholders: readonly (readonly [RegExp, string])[] = [
  [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, '<time>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '<ip>'],
  [/(?<![\w-])-(?=\d)/g, ''],
  [/\b(?:0x[0-9a-f]{8,}|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,})\b/gi, '<hex>'],
  [/"([^"\\]|\\.)*"|(?<!\w)'[^'\n]*'(?!\w)/g, '<string>'],
  [/\d+(\.\d+)?/g, '<number>'],
  [/\s+/g, ' '],
];

/**
 * Reduces a log line to its message template: the first line, with times, uuids, addresses, long hex that holds a letter, quoted strings and numbers of any length replaced by placeholders, so an id of 9 digits and one of 2 read alike, a minus sign dropped from a number that stands alone so `-42` and `42` read alike, spaces collapsed and the length capped.
 * @param text The log line.
 * @returns The template.
 */
export function template(text: string): string {
  const first = text.split('\n', 1)[0] ?? '';
  const replaced = placeholders.reduce(
    (line, [pattern, name]) => line.replace(pattern, name),
    first,
  );
  return Array.from(replaced.trim()).slice(0, longest).join('');
}

/** A `name=value` field of a log line that names the job or service it ran, such as `entrypoint=nightly_sync`. */
const subjectField = /\b(?:entrypoint|job|service|task|worker)=([\w.-]{1,60})/;

/** What a headline drops: a leading label with an id such as `Job (48213):`, any group in parentheses, `name=value` fields, quoted text, links, email addresses, and times, uuids, addresses and words holding long hex, so no value a line carries reaches a title. */
const noise: readonly RegExp[] = [
  /^\w+ \([^()]*\):\s*/,
  /\([^()]*\)/g,
  /\S+=\S+/g,
  /"([^"\\]|\\.)*"|(?<!\w)'[^'\n]*'(?!\w)/g,
  /\bhttps?:\/\/\S+/g,
  /\S+@\S+/g,
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g,
  /\S*\b(0x)?(?=[0-9a-f]*\d)[0-9a-f]{8,}\b\S*/gi,
];

/** The longest headline. */
const headlineLength = 120;

/**
 * Reads what a person needs from a log line for a title: the job or service a field names, and what happened, with ids, fields and groups in parentheses left out and real numbers kept.
 * @param text The log line.
 * @returns The job or service the line names, if any, and what happened, empty when nothing readable is left.
 */
export function headline(text: string): {
  readonly subject: string | undefined;
  readonly what: string;
} {
  const first = text.split('\n', 1)[0] ?? '';
  const what = noise
    .reduce((line, pattern) => line.replace(pattern, ' '), first)
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/^[\s,.;:-]+|[\s,;:-]+$/g, '');
  return {
    subject: subjectField.exec(first)?.[1],
    what: Array.from(what).slice(0, headlineLength).join(''),
  };
}

/**
 * Names the kind of error a log line is, the same for every line of one template from one service.
 * @param entry The log line.
 * @returns Sixteen hex characters of the sha256 of the source, the service and the template.
 */
export function fingerprint(entry: LogEntry): string {
  return createHash('sha256')
    .update(`${entry.source}\n${entry.service}\n${template(entry.text)}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}
