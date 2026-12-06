import { fromThrowing } from '@edgar/core';
import { z } from 'zod';

/** The NUL character, which Postgres refuses in text and jsonb. */
export const nul = String.fromCodePoint(0);

/**
 * Cuts text to a byte budget at a UTF-8 boundary, so a stored row never breaks its size check.
 * @param text The text.
 * @param max The budget in bytes.
 * @returns The text, or its longest head that fits.
 */
export function clipBytes(text: string, max: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= max) return text;
  let end = max;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

/**
 * Removes the NUL character, which Postgres refuses in text and jsonb.
 * @param text The text.
 * @returns The text without it.
 */
export function clean(text: string): string {
  return text.replaceAll(nul, '');
}

/** The longest instruction a person wait takes beside or instead of an answer, and a run that picks a card back up carries. */
export const longestInstruction = 4000;

/**
 * Cuts text to at most a number of UTF-16 code units, as a schema counts them, never between the two halves of one character, which jsonb refuses.
 * @param text The text.
 * @param max The most code units.
 * @returns The text, or its longest head that fits.
 */
export function clipUnits(text: string, max: number): string {
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** The longest summary a title that arrived as JSON is replaced by. */
const summaryLength = 80;

/**
 * Cuts text at the last whole word within a limit, marking the cut with an ellipsis.
 * @param text The text, on one line.
 * @param max The most characters kept before the ellipsis.
 * @returns The text, or its cut start followed by an ellipsis.
 */
function cutAtWord(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`;
}

/**
 * Makes a title people can read: a title that parses as a JSON object or array is replaced by its first string field among `title`, `summary`, `message` and `name`, else by its compact text cut at a word within 80 characters; any other title, including invalid JSON, is returned as it is.
 * @param title The title as the feeder gave it.
 * @returns The readable title.
 */
export function readableTitle(title: string): string {
  const text = title.trim();
  if (!/^[[{]/.test(text)) return title;
  const parsed = fromThrowing(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) return title;
  const fields = z.record(z.string(), z.unknown()).safeParse(parsed.value);
  const named = (fields.success ? ['title', 'summary', 'message', 'name'] : [])
    .map((key) => fields.data?.[key])
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return cutAtWord(
    (named ?? JSON.stringify(parsed.value)).replace(/\s+/g, ' ').trim(),
    summaryLength,
  );
}
