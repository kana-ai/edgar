import { describe, expect, test } from 'bun:test';
import type { LogLine, LogRow } from '#ui/data-display/log-lines';
import {
  columnsOf,
  LINE_HEIGHT,
  offsetsOf,
  rowAt,
  rowHeight,
  STAGE_HEIGHT,
  windowOf,
} from '#ui/data-display/log-window';

const line = (n: number): LogLine => ({
  kind: 'line',
  id: `build-${n}`,
  n,
  stage: 'build',
  tool: undefined,
  format: 'plain',
  text: '',
  raw: '',
  time: '09:00',
});

const stage: LogRow = {
  kind: 'stage',
  id: 'build',
  group: {
    name: 'build',
    slug: 'build',
    label: 'build',
    state: undefined,
    took: undefined,
    lines: [],
  },
};

describe('offsetsOf and rowAt', () => {
  test('a stage header is taller than a line, and a height finds its row', () => {
    const offsets = offsetsOf([stage, line(1), line(2)]);
    expect(offsets).toEqual([
      0,
      STAGE_HEIGHT,
      STAGE_HEIGHT + LINE_HEIGHT,
      STAGE_HEIGHT + 2 * LINE_HEIGHT,
    ]);
    expect([rowAt(offsets, 0), rowAt(offsets, STAGE_HEIGHT + 5), rowAt(offsets, 10_000)]).toEqual([
      0, 1, 2,
    ]);
  });
});

describe('windowOf', () => {
  test('draws only the rows in view and a margin, the rest stood in by room above and below', () => {
    const offsets = offsetsOf(Array.from({ length: 20_000 }, (_, i) => line(i + 1)));
    const view = windowOf(offsets, 100_000, 600);
    expect(view.end - view.start).toBeLessThan(60);
    expect(view.before).toBe(view.start * LINE_HEIGHT);
    expect(view.before + (view.end - view.start) * LINE_HEIGHT + view.after).toBe(
      20_000 * LINE_HEIGHT,
    );
  });

  test('an empty log draws nothing', () => {
    expect(windowOf(offsetsOf([]), 0, 600)).toEqual({ start: 0, end: 0, before: 0, after: 0 });
  });
});

describe('columnsOf and rowHeight', () => {
  test('a tab moves to the next stop of eight and a wide character takes two columns', () => {
    expect([columnsOf('ab'), columnsOf('a\tb'), columnsOf('界x'), columnsOf('ok ✅')]).toEqual([
      2, 9, 3, 5,
    ]);
  });

  const text = (value: string, tool?: string): LogLine => ({
    ...line(1),
    text: value,
    raw: value,
    tool,
  });
  const wrap = { width: 856, char: 8, gutter: 120 };

  test('a wrapped line takes as many rows as its text needs in the room past the gutter', () => {
    expect(rowHeight(text('x'.repeat(90)), wrap)).toBe(LINE_HEIGHT);
    expect(rowHeight(text('x'.repeat(91)), wrap)).toBe(2 * LINE_HEIGHT);
    expect(rowHeight(text('x'.repeat(181)), wrap)).toBe(3 * LINE_HEIGHT);
  });

  test('tool output has less room, as it sits in under its call', () => {
    expect(rowHeight(text('x'.repeat(88), 't1'), wrap)).toBe(2 * LINE_HEIGHT);
  });

  test('without wrap, before the pane is measured, and for stages and tool calls the height is fixed', () => {
    const long = text('x'.repeat(500));
    expect(rowHeight(long, undefined)).toBe(LINE_HEIGHT);
    expect(rowHeight(long, { ...wrap, width: 0 })).toBe(LINE_HEIGHT);
    expect(rowHeight(stage, wrap)).toBe(STAGE_HEIGHT);
  });

  test('offsets add up each row height', () => {
    expect(offsetsOf([stage, text('x'.repeat(181))], (row) => rowHeight(row, wrap))).toEqual([
      0,
      STAGE_HEIGHT,
      STAGE_HEIGHT + 3 * LINE_HEIGHT,
    ]);
  });
});
