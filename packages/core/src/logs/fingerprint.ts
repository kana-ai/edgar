import { createHash } from 'node:crypto';
import type { LogEntry } from './entry';

const longest = 300;

const placeholders: readonly (readonly [RegExp, string])[] = [
  [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, '<time>'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '<ip>'],
  [/\b(0x)?(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '<hex>'],
  [/"([^"\\]|\\.)*"|(?<!\w)'[^'\n]*'(?!\w)/g, '<string>'],
  [/\d+(\.\d+)?/g, '<number>'],
  [/\s+/g, ' '],
];

/**
 * Reduces a log line to its message template: the first line, with times, uuids, addresses, long hex, quoted strings and numbers replaced by placeholders, spaces collapsed and the length capped.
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
