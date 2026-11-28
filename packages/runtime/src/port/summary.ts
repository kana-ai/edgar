import { redactor } from '../transcript/redact';

/** The longest summary kept, in characters, the ellipsis included. */
export const summaryLimit = 120;

/** The input fields that name what a tool works on, most telling first. */
const keyFields = [
  'file_path',
  'path',
  'notebook_path',
  'command',
  'pattern',
  'url',
  'query',
  'description',
] as const;

/** The longest field read when no key field is present, so a file body is never taken for a summary. */
const shortField = 200;

const scrub = redactor([]);

/**
 * Picks the text that says what a tool works on: the first key field, else the first short text field.
 * @param input The tool's input.
 * @returns The text, or undefined when the input is not an object or holds no such text.
 */
function keyArgument(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  const fields = Object.entries(input).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '',
  );
  const named = keyFields
    .map((key) => fields.find(([field]) => field === key))
    .find((entry) => entry !== undefined);
  return (named ?? fields.find(([, value]) => value.length <= shortField))?.[1];
}

/**
 * Turns a tool's input into a short line for the transcript: its key argument on one line, key shapes and bearer values redacted, cut to 120 characters with an ellipsis.
 * @param input The tool's input.
 * @returns The summary, or undefined for an unknown or empty input.
 */
export function toolSummary(input: unknown): string | undefined {
  const text = keyArgument(input);
  if (text === undefined) return undefined;
  const line = String(scrub(text)).replace(/\s+/g, ' ').trim();
  if (line === '') return undefined;
  return line.length > summaryLimit ? `${line.slice(0, summaryLimit - 1)}…` : line;
}
