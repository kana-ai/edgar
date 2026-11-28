import { describe, expect, test } from 'bun:test';
import {
  barBox,
  liveStages,
  liveWidth,
  nowShift,
  roomFor,
  secondsAt,
  tagWidthPx,
  timeScale,
  toPercent,
} from '#ui/timeline/geometry';
import type { TimelineStage } from '#ui/timeline/index';

describe('liveStages', () => {
  const stage: TimelineStage = {
    id: 's1',
    label: 'Build',
    number: 1,
    state: 'live',
    span: { start: 0, end: 40 },
    steps: [
      { id: 'a', label: 'Plan', kind: 'model', state: 'done', span: { start: 0, end: 10 } },
      { id: 'b', label: 'Edit', kind: 'tool', state: 'live', span: { start: 10, end: 40 } },
      { id: 'c', label: 'Push', kind: 'commit', state: 'todo' },
    ],
  };

  test('stretches running bars to the moment shown and leaves finished and unstarted rows alone', () => {
    const [moved] = liveStages([stage], 55);
    expect([moved?.span, ...(moved?.steps ?? []).map((step) => step.span)]).toEqual([
      { start: 0, end: 55 },
      { start: 0, end: 10 },
      { start: 10, end: 55 },
      undefined,
    ]);
  });

  test('a run that is not live, or a moment before the drawn end, changes nothing', () => {
    expect(liveStages([stage], undefined)).toEqual([stage]);
    expect(liveStages([stage], 30)).toEqual([stage]);
  });
});

const labels = (seconds: number): readonly string[] => timeScale(seconds).ticks.map((t) => t.label);

describe('timeScale', () => {
  test.each([
    [21 * 60, ['0', '5m', '10m', '15m', '20m', '25m']],
    [38 * 60, ['0', '10m', '20m', '30m', '40m']],
    [62 * 60, ['0', '15m', '30m', '45m', '1h', '1h 15m']],
    [9 * 60, ['0', '2m', '4m', '6m', '8m', '10m']],
    [20 * 60, ['0', '5m', '10m', '15m', '20m']],
  ] as const)('%d seconds reads %j', (seconds, expected) => {
    expect(labels(seconds)).toEqual(expected);
  });

  test('the last tick sits at 100% and no axis is shorter than a minute', () => {
    const scale = timeScale(0);
    expect(scale.end).toBe(60);
    expect(scale.ticks.at(-1)?.percent).toBe(100);
  });

  test('never draws more than six intervals, even past a day', () => {
    for (const seconds of [5, 59, 61, 3601, 86400 * 3 + 1]) {
      const scale = timeScale(seconds);
      expect(scale.ticks.length).toBeLessThanOrEqual(7);
      expect(scale.end).toBeGreaterThanOrEqual(seconds);
    }
  });
});

describe('barBox', () => {
  test('places a span in percent of the scale', () => {
    expect(barBox(300, 600, 1500)).toEqual({ left: 20, width: 20 });
  });

  test('keeps a sliver for an instant step and never runs past the track', () => {
    expect(barBox(1500, 1500, 1500)).toEqual({ left: 99.4, width: 0.6 });
  });

  test('clamps spans outside the scale', () => {
    expect(toPercent(-10, 100)).toBe(0);
    expect(toPercent(200, 100)).toBe(100);
  });
});

describe('roomFor', () => {
  const track = 500;

  test('stretches the axis so the tag ends at the right edge', () => {
    const end = roomFor(600, 'merged', track);
    const stopPx = (600 / end) * track;
    expect(stopPx + tagWidthPx('merged')).toBeCloseTo(track);
  });

  test('a tag wider than half the track asks for at most twice the stop', () => {
    expect(roomFor(600, 'x'.repeat(200), track)).toBe(1200);
  });

  test('a run ending 70 minutes in with a short tag gets a 90 minute axis', () => {
    expect(timeScale(roomFor(70 * 60, 'waiting 32m')).end).toBe(90 * 60);
  });
});

describe('secondsAt', () => {
  test('counts on smoothly from the server value', () => {
    expect(secondsAt(60, 1250, false)).toBe(61.25);
  });

  test('steps once a second with reduced motion, and never goes back', () => {
    expect(secondsAt(60, 1999, true)).toBe(61);
    expect(secondsAt(60, -500, false)).toBe(60);
  });
});

describe('live styles', () => {
  test('a running bar grows from its start with --now and stays inside the track', () => {
    expect(liveWidth(300, 1200, 600)).toBe(
      'clamp(0.6%, calc((var(--now, 600) - 300) / 1200 * 100%), 75%)',
    );
  });

  test('the now line layer shifts by the share of the axis --now reached, at most all of it', () => {
    expect(nowShift(1200, 600)).toBe('translateX(calc(min(var(--now, 600), 1200) / 1200 * 100%))');
  });
});
