import { formatDuration } from '#ui/data-display/index';
import type { TimelineStage } from './types';

export type Tick = { at: number; percent: number; label: string };

/** The axis: `end` is where 100% sits, a whole number of steps past the last moment shown. */
type Scale = { end: number; ticks: readonly Tick[] };

/** A bar's place on the track, in percent of its width. */
type Box = { left: number; width: number };

const STEPS = [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
const MAX_INTERVALS = 6;
const DAY = 86400;
const MIN_BAR_PERCENT = 0.6;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Picks the smallest round step that keeps the axis to six intervals or fewer. */
export const timeScale = (lastSecond: number): Scale => {
  const span = Math.max(lastSecond, 60);
  const step =
    STEPS.find((s) => span / s <= MAX_INTERVALS) ?? Math.ceil(span / MAX_INTERVALS / DAY) * DAY;
  const end = Math.ceil(span / step) * step;
  const ticks: Tick[] = [];
  for (let at = 0; at <= end; at += step) {
    ticks.push({ at, percent: (at / end) * 100, label: at === 0 ? '0' : formatDuration(at) });
  }
  return { end, ticks };
};

export const toPercent = (at: number, end: number): number => clamp((at / end) * 100, 0, 100);

/** Very short spans keep a sliver so they stay visible; the bar never runs past the track. */
export const barBox = (start: number, stop: number, end: number): Box => {
  const width = Math.max(toPercent(stop, end) - toPercent(start, end), MIN_BAR_PERCENT);
  return { left: Math.min(toPercent(start, end), 100 - width), width };
};

/**
 * shortcut: tag width is estimated from its length (12px Inter, about 7px a character); the run
 * timeline measures its track and passes it in, and 460px stands in until it is measured.
 * Measure the tag too if a font change makes the estimate miss.
 */
const CHAR_PX = 7;
const TAG_PAD_PX = 6;
const MIN_TRACK_PX = 460;

export const tagWidthPx = (text: string): number => text.length * CHAR_PX + TAG_PAD_PX;

/**
 * The axis length that leaves room for `text` after a bar ending at `stop`, as the tags always sit
 * after their bar. A tag wider than half the track asks for no more than twice the stop.
 */
export const roomFor = (stop: number, text: string, trackPx: number = MIN_TRACK_PX): number =>
  (stop * trackPx) / (trackPx - Math.min(tagWidthPx(text), trackPx / 2));

/** Stretches every running row's bar to the moment shown, so a live run keeps moving between page refreshes. */
export const liveStages = (
  stages: readonly TimelineStage[],
  now: number | undefined,
): readonly TimelineStage[] => {
  if (now === undefined) return stages;
  const stretch = <T extends { state: string; span?: { start: number; end: number } | undefined }>(
    row: T,
  ): T =>
    row.state === 'live' && row.span !== undefined && row.span.end < now
      ? { ...row, span: { start: row.span.start, end: now } }
      : row;
  return stages.map((stage) => ({ ...stretch(stage), steps: stage.steps.map(stretch) }));
};

/**
 * The seconds since the run started at a moment after the server's value; with reduced motion it steps once a second.
 * @param from Seconds since the run started when the server drew the page.
 * @param elapsedMs Milliseconds since that value arrived.
 * @param reduced True when the reader asked for reduced motion.
 * @returns The seconds to show.
 */
export const secondsAt = (from: number, elapsedMs: number, reduced: boolean): number => {
  const elapsed = Math.max(0, elapsedMs) / 1000;
  return from + (reduced ? Math.floor(elapsed) : elapsed);
};

/**
 * The CSS width of a running bar, read from the `--now` seconds its timeline sets each frame, kept inside the track like `barBox`.
 * @param start The second the bar starts.
 * @param end The axis length in seconds.
 * @param drawn The seconds the server drew, used until the first frame sets `--now`.
 * @returns The CSS width.
 */
export const liveWidth = (start: number, end: number, drawn: number): string =>
  `clamp(${MIN_BAR_PERCENT}%, calc((var(--now, ${drawn}) - ${start}) / ${end} * 100%), ${100 - toPercent(start, end)}%)`;

/**
 * The CSS transform of the now line's track-wide layer: a shift by the share of the axis `--now` has reached, so the line moves without a redraw.
 * @param end The axis length in seconds.
 * @param drawn The seconds the server drew, used until the first frame sets `--now`.
 * @returns The CSS transform.
 */
export const nowShift = (end: number, drawn: number): string =>
  `translateX(calc(min(var(--now, ${drawn}), ${end}) / ${end} * 100%))`;
