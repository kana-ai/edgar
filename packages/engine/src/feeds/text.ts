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

/** The most bytes a stored title takes. */
const titleBytes = 4096;

/** The most bytes a stored body takes. */
const bodyBytes = 65_536;

/** The text of an item: its title and its body. */
export interface ItemText {
  readonly title: string;
  readonly body: string;
}

/**
 * Cuts text at the last whole word within a limit, marking the cut with an ellipsis, never between the two halves of one character.
 * @param text The text, on one line.
 * @param max The most characters kept before the ellipsis.
 * @returns The text, or its cut start followed by an ellipsis.
 */
function cutAtWord(text: string, max: number): string {
  return text.length <= max ? text : `${clipUnits(text, max).replace(/\s+\S*$/, '')}…`;
}

/**
 * Reads the first string a parsed JSON value names under `title`, `summary`, `message` or `name`, looking one level down into an object it holds, such as `error`.
 * @param value The parsed value.
 * @param deep Whether a nested object may be read.
 * @returns The string, or undefined.
 */
function namedIn(value: unknown, deep: boolean): string | undefined {
  const fields = z.record(z.string(), z.unknown()).safeParse(value);
  if (!fields.success) return undefined;
  const found = ['title', 'summary', 'message', 'name']
    .map((key) => fields.data[key])
    .find((each): each is string => typeof each === 'string' && each.trim() !== '');
  if (found !== undefined || !deep) return found;
  return Object.values(fields.data)
    .map((each) => namedIn(each, false))
    .find((each) => each !== undefined);
}

/**
 * Makes a title people can read: a title that parses as a JSON object or array is replaced by its first string field among `title`, `summary`, `message` and `name`, also one level down, else by its compact text cut at a word within 80 characters; any other title, including invalid JSON, is returned as it is.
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
  const named = namedIn(parsed.value, true) ?? JSON.stringify(parsed.value);
  return cutAtWord(named.replace(/\s+/g, ' ').trim(), summaryLength);
}

/**
 * Cleans and bounds the text of an item as it is stored: a title that arrived as JSON becomes a short readable summary, and the original, bounded as a title is, leads the body.
 * @param title The title as the feeder gave it.
 * @param body The body as the feeder gave it.
 * @returns The title and body to store.
 */
export function cleanedText(title: string, body: string): ItemText {
  const first = clean(title);
  const readable = readableTitle(first);
  const lead = clipBytes(first, titleBytes);
  const whole = readable === first ? body : `${lead}\n\n${body}`;
  return { title: clipBytes(readable, titleBytes), body: clipBytes(clean(whole), bodyBytes) };
}

/**
 * Tells whether a stored text and an item's text are the same text, so that a change in how EDGAR cleans or shows text never counts as a person's edit: the stored side matches as it is, or as it would be cleaned today.
 * @param stored The text a run or an item row stored, possibly before the cleaning of today.
 * @param item The item's text, cleaned as it is stored today.
 * @returns True when a person changed nothing.
 */
export function sameText(
  stored: { readonly title: string | null; readonly body: string | null },
  item: ItemText,
): boolean {
  const { title, body } = stored;
  if (title === null || body === null) return false;
  if (title === item.title && body === item.body) return true;
  const today = cleanedText(title, body);
  return today.title === item.title && today.body === item.body;
}

/**
 * Writes a text in a form that keeps every word and drops only the markdown a tracker may add or change when it stores the text: backslash escapes, angle brackets around a link's target, a link whose text is its own target, star and plus bullets, trailing spaces and runs of blank lines. Words a person added still differ.
 * shortcut: an image the tracker hosts again under its own address still differs, so a card holding one reads as edited and is left alone, or, once a poll kept its baseline, is written again with the same words; absorb hosted images if filed cards ever carry many.
 * @param text The text.
 * @returns The text in that form.
 */
export function markdownNeutral(text: string): string {
  return text
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, '$1')
    .replace(/\]\(<([^>\n]*)>\)/g, ']($1)')
    .replace(/\[([^\]\n]*)\]\(([^)\s]*)\)/g, (whole: string, label: string, target: string) =>
      label === target ? target : whole,
    )
    .replace(/^(\s*)[*+] /gm, '$1- ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Tells whether two texts say the same words once both are cleaned as items are stored and written as `markdownNeutral` writes them, so a tracker's own rewriting of a text Edgar wrote never reads as a person's edit; a poll's edit check stays exact with `sameText`.
 * @param stored The text Edgar wrote or means to write.
 * @param item The text a tracker holds, cleaned as an item is stored.
 * @returns True when the words are the same.
 */
export function sameWords(stored: ItemText, item: ItemText): boolean {
  const cleaned = cleanedText(stored.title, stored.body);
  return (
    markdownNeutral(cleaned.title) === markdownNeutral(item.title) &&
    markdownNeutral(cleaned.body) === markdownNeutral(item.body)
  );
}
