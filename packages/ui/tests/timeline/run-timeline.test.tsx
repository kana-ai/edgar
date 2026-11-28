import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { liveWidth, nowShift } from '#ui/timeline/geometry';
import { RunTimeline, type TimelineStage, type TimelineStep } from '#ui/timeline/index';

const m = (minutes: number): number => Math.round(minutes * 60);

const STAGES: readonly TimelineStage[] = [
  {
    id: 's1',
    number: 1,
    label: 'Triage',
    state: 'done',
    span: { start: 0, end: m(0.6) },
    steps: [],
  },
  {
    id: 's2',
    number: 2,
    label: 'Plan',
    state: 'done',
    span: { start: m(0.6), end: m(3.2) },
    steps: [
      {
        id: 'p1',
        kind: 'model',
        label: 'Write the plan',
        state: 'done',
        span: { start: m(0.9), end: m(3.2) },
      },
    ],
  },
  {
    id: 's4',
    number: 4,
    label: 'Review',
    state: 'live',
    span: { start: m(11.5), end: m(21) },
    tag: { text: 'round 2', tone: 'run' },
    steps: [
      {
        id: 'r1',
        kind: 'model',
        label: 'Round 1: 2 notes',
        state: 'failed',
        span: { start: m(11.5), end: m(15) },
        tag: { text: 'changes asked', tone: 'bad' },
      },
      {
        id: 'w1',
        kind: 'tool',
        label: 'Budget reached',
        state: 'waiting',
        span: { start: m(15), end: m(18) },
      },
    ],
  },
  { id: 's5', number: 5, label: 'Checks', state: 'todo', tag: { text: 'not started' }, steps: [] },
];

const row = (label: string): HTMLElement => {
  const li = screen.getByText(label).closest('li');
  if (li === null) throw new Error(`no row for ${label}`);
  return li;
};

describe('RunTimeline', () => {
  test('draws an axis from the latest moment and the legend', () => {
    render(<RunTimeline stages={STAGES} now={m(21)} onSelect={() => undefined} />);
    for (const label of ['0', '5m', '10m', '15m', '20m', '25m']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByRole('list', { name: 'Legend' })).toHaveTextContent(
      'ModelToolStageWaiting on youFailed',
    );
  });

  test('a finished span shows its duration; a todo stage has no bar', () => {
    const { container } = render(<RunTimeline stages={STAGES} onSelect={() => undefined} />);
    expect(row('Write the plan')).toHaveTextContent('2m 18s');
    expect(row('Checks').querySelector('[data-bar]')).toBeNull();
    expect(row('Checks')).toHaveTextContent('not started');
    expect(container.querySelector('[data-now]')).toBeNull();
  });

  test('bars take their state: failed, hatched waiting, live', () => {
    render(<RunTimeline stages={STAGES} onSelect={() => undefined} />);
    expect(row('Round 1: 2 notes').querySelector('[data-bar]')).toHaveAttribute('data-bar', 'bad');
    expect(row('Budget reached').querySelector('[data-bar]')).toHaveAttribute('data-bar', 'wait');
    expect(row('Review').querySelector('[data-bar]')).toHaveAttribute('data-bar', 'live');
    expect(screen.getByText('changes asked')).toHaveClass('text-bad');
  });

  test('a good tag reads in the ok tone behind a tick', () => {
    const told: TimelineStep = {
      id: 'o1',
      kind: 'tool',
      label: 'Told the card',
      state: 'done',
      span: { start: 0, end: 5 },
      tag: { text: 'Card told', tone: 'good' },
    };
    render(
      <RunTimeline
        stages={[{ id: 's7', number: 7, label: 'Pull request', state: 'done', steps: [told] }]}
        onSelect={() => undefined}
      />,
    );
    const tag = screen.getByText('Card told');
    expect(tag).toHaveClass('text-ok');
    expect(tag.querySelector('svg')).not.toBeNull();
  });

  test('tags sit after their bar and the axis leaves room for the last one', () => {
    render(
      <RunTimeline
        stages={[
          {
            id: 'x',
            number: 6,
            label: 'Edge',
            state: 'done',
            span: { start: m(10), end: m(25) },
            tag: { text: 'merged' },
            steps: [],
          },
        ]}
        onSelect={() => undefined}
      />,
    );
    const tag = screen.getByText('merged');
    expect(tag).toHaveAttribute('data-side', 'after');
    expect(screen.getByText('30m')).toBeInTheDocument();
    expect(tag).toHaveStyle({ left: `${(25 / 30) * 100}%` });
  });

  test('a span without a tag still ends inside the axis', () => {
    render(
      <RunTimeline
        stages={[
          {
            id: 'y',
            number: 1,
            label: 'Live',
            state: 'live',
            span: { start: 0, end: m(20) },
            steps: [],
          },
        ]}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByText('20m')).toBeInTheDocument();
    expect(screen.queryByText('25m')).toBeNull();
  });

  test('a live run draws the now line from --now; a row selects by id and is marked current', () => {
    const picked: string[] = [];
    const { container } = render(
      <RunTimeline
        stages={STAGES}
        now={m(21)}
        selectedKey="r1"
        onSelect={(id) => {
          picked.push(id);
        }}
      />,
    );
    const layer = container.querySelector('[data-now]')?.parentElement;
    expect(layer?.style.transform).toBe(nowShift(m(25), m(21)));
    expect(container.firstElementChild).toHaveStyle({ '--now': String(m(21)) });
    expect(row('Round 1: 2 notes').querySelector('button')).toHaveAttribute('aria-current', 'true');
    fireEvent.click(screen.getByText('Plan'));
    expect(picked).toEqual(['s2']);
  });

  test('a running bar grows from --now, a finished one keeps its width', () => {
    render(<RunTimeline stages={STAGES} now={m(21)} onSelect={() => undefined} />);
    expect(row('Review').querySelector('[data-bar]')).toHaveStyle({
      width: liveWidth(m(11.5), m(25), m(21)),
    });
    expect(row('Write the plan').querySelector('[data-bar]')?.getAttribute('style')).not.toContain(
      '--now',
    );
  });
});

describe('RunTimeline live clock', () => {
  const frames: FrameRequestCallback[] = [];
  const real = { raf: globalThis.requestAnimationFrame, media: window.matchMedia };
  const reduce = (matches: boolean) => {
    window.matchMedia = (query: string) => {
      const list = real.media.call(window, query);
      return Object.defineProperty(list, 'matches', { value: matches });
    };
  };
  beforeEach(() => {
    frames.length = 0;
    globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  });
  afterEach(() => {
    globalThis.requestAnimationFrame = real.raf;
    window.matchMedia = real.media;
  });
  const tick = (ms: number) => {
    const next = frames.shift();
    if (next === undefined) throw new Error('no frame asked for');
    act(() => {
      next(performance.now() + ms);
    });
  };

  test('each frame writes the seconds since the server value to --now, between whole seconds too', () => {
    reduce(false);
    const { container } = render(
      <RunTimeline stages={STAGES} now={m(21)} onSelect={() => undefined} />,
    );
    tick(2500);
    expect(container.firstElementChild).toHaveStyle({ '--now': String(m(21) + 2.5) });
  });

  test('with reduced motion --now steps once a second', () => {
    reduce(true);
    const { container } = render(
      <RunTimeline stages={STAGES} now={m(21)} onSelect={() => undefined} />,
    );
    tick(2500);
    expect(container.firstElementChild).toHaveStyle({ '--now': String(m(21) + 2) });
  });

  test('the axis grows once the now line reaches its end', () => {
    reduce(false);
    render(<RunTimeline stages={STAGES} now={m(21)} onSelect={() => undefined} />);
    expect(screen.queryByText('30m')).toBeNull();
    tick(m(5) * 1000);
    expect(screen.getByText('30m')).toBeInTheDocument();
  });
});

describe('RunTimeline folds', () => {
  test('a stage chevron hides and shows its steps and their bars', () => {
    render(<RunTimeline stages={STAGES} onSelect={() => undefined} />);
    const chevron = screen.getByRole('button', { name: 'Steps of Review' });
    expect(chevron).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(chevron);
    expect(chevron).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Round 1: 2 notes')).toBeNull();
    expect(screen.queryByText('Budget reached')).toBeNull();
    expect(screen.getByText('Write the plan')).toBeInTheDocument();
    fireEvent.click(chevron);
    expect(screen.getByText('Budget reached')).toBeInTheDocument();
  });

  test('Collapse all folds every stage with steps, Expand all opens them again', () => {
    render(<RunTimeline stages={STAGES} onSelect={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByText('Write the plan')).toBeNull();
    expect(screen.queryByText('Round 1: 2 notes')).toBeNull();
    expect(screen.getByRole('button', { name: 'Steps of Plan' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('Write the plan')).toBeInTheDocument();
    expect(screen.getByText('Round 1: 2 notes')).toBeInTheDocument();
  });

  test('a stage without steps has no chevron; steps draw the rail, the last one the elbow', () => {
    render(<RunTimeline stages={STAGES} onSelect={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Steps of Triage' })).toBeNull();
    expect(row('Round 1: 2 notes').querySelector('[data-tree="rail"]')).not.toBeNull();
    expect(row('Round 1: 2 notes').querySelector('[data-tree="arm"]')).not.toBeNull();
    expect(row('Budget reached').querySelector('[data-tree="elbow"]')).not.toBeNull();
    expect(row('Write the plan').querySelector('[data-tree="elbow"]')).not.toBeNull();
  });
});
