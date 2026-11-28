import type { LogRow } from './log-lines';

/** The height of one line of text, in pixels; a wrapped line takes a whole number of them. */
export const LINE_HEIGHT = 20;

/** The height of a stage's header, in pixels. */
export const STAGE_HEIGHT = 32;

/** How many rows are drawn past each edge of the view, so a fast scroll shows no gap. */
const OVERSCAN = 12;

/** The rows to draw and the room left above and below them. */
export type LogWindow = {
  readonly start: number;
  readonly end: number;
  readonly before: number;
  readonly after: number;
};

/** The room a line's text has when lines wrap: the pane's width, one character's width and the gutter's width, in pixels. */
export type Wrap = { readonly width: number; readonly char: number; readonly gutter: number };

/** The room after a line's text, in pixels. */
const END_PAD = 16;

/** How far a tool's output sits in from its call, in pixels. */
export const TOOL_INDENT = 18;

const WIDE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Extended_Pictographic}/u;

/**
 * Counts the monospace columns a text takes: a tab moves to the next stop of eight, a wide character takes two.
 * shortcut: tab stops are counted from the line's start, not from each wrapped row; the pane measures a row that overflows and corrects its height.
 * @param text The text.
 * @returns The columns.
 */
export const columnsOf = (text: string): number => {
  let columns = 0;
  for (const char of text) {
    if (char === '\t') columns += 8 - (columns % 8);
    else columns += WIDE.test(char) ? 2 : 1;
  }
  return columns;
};

/**
 * The height of a row: a stage header, a tool call on one line, or a line that takes as many rows as its text needs when lines wrap.
 * @param row The row.
 * @param wrap The room a line has, or undefined when long lines scroll sideways; a pane not measured yet counts one row a line.
 * @returns The height in pixels.
 */
export const rowHeight = (row: LogRow, wrap: Wrap | undefined): number => {
  if (row.kind === 'stage') return STAGE_HEIGHT;
  if (row.kind === 'tool' || wrap === undefined || wrap.width <= 0) return LINE_HEIGHT;
  const indent = row.tool === undefined ? 0 : TOOL_INDENT;
  const columns = Math.max(
    1,
    Math.floor((wrap.width - wrap.gutter - indent - END_PAD) / wrap.char),
  );
  return LINE_HEIGHT * Math.max(1, Math.ceil(columnsOf(row.text) / columns));
};

/**
 * Adds up where each row starts.
 * @param rows The rows.
 * @param heightOf The height of a row; one line each when not given.
 * @returns One more offset than rows; the last is the whole height.
 */
export const offsetsOf = (
  rows: readonly LogRow[],
  heightOf: (row: LogRow) => number = (row) => rowHeight(row, undefined),
): readonly number[] => {
  const offsets = [0];
  let top = 0;
  for (const row of rows) {
    top += heightOf(row);
    offsets.push(top);
  }
  return offsets;
};

/**
 * Finds the row at a height by halving.
 * @param offsets The row offsets.
 * @param y The height, in pixels from the top.
 * @returns The last row that starts at or above it.
 */
export const rowAt = (offsets: readonly number[], y: number): number => {
  let low = 0;
  let high = Math.max(0, offsets.length - 2);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((offsets[middle] ?? 0) <= y) low = middle;
    else high = middle - 1;
  }
  return low;
};

/**
 * Picks the rows a view shows, with a margin on each side.
 * @param offsets The row offsets.
 * @param top How far the view is scrolled.
 * @param height How tall the view is.
 * @returns The rows to draw and the room around them.
 */
export const windowOf = (offsets: readonly number[], top: number, height: number): LogWindow => {
  const count = offsets.length - 1;
  const total = offsets.at(-1) ?? 0;
  const start = Math.max(0, rowAt(offsets, top) - OVERSCAN);
  const end = Math.min(count, rowAt(offsets, top + height) + OVERSCAN + 1);
  const before = offsets[start] ?? 0;
  return { start, end, before, after: Math.max(0, total - (offsets[end] ?? total)) };
};
