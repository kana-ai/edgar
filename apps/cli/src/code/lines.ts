import { err, ok, type Result } from '@edgar/core';

/** A run of lines, 1-based and inclusive. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

/**
 * Splits text into its lines, without the empty line after a final newline.
 * @param text The text.
 * @returns The lines.
 */
export function splitLines(text: string): readonly string[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * Reads a range written `a-b`, or one line `a`; an end past the last line stops at the last line.
 * @param text The range as written.
 * @param count The number of lines in the file.
 * @returns The range, or why it is not one.
 */
export function parseRange(text: string, count: number): Result<Range, string> {
  const match = /^(\d+)(?:-(\d+))?$/.exec(text);
  const start = Number(match?.[1]);
  const end = Number(match?.[2] ?? match?.[1]);
  if (match === null || start < 1 || end < start)
    return err(`"${text}" is not a line range; write a-b with 1 <= a <= b`);
  if (start > count) return err(`line ${start} is past the end of the file (${count} lines)`);
  return ok({ start, end: Math.min(end, count) });
}

/**
 * Prints lines with their numbers, right-aligned.
 * @param lines Every line of the file.
 * @param range The lines to print.
 * @returns One string, a numbered line per line.
 */
export function numbered(lines: readonly string[], range: Range): string {
  const width = String(range.end).length;
  return lines
    .slice(range.start - 1, range.end)
    .map((line, index) => `${String(range.start + index).padStart(width)}  ${line}`)
    .join('\n');
}
