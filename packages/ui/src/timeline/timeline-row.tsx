import { formatDuration, KindTile, ROW_BUTTON, type TileTone } from '#ui/data-display/index';
import {
  AiBrain01Icon,
  Alert02Icon,
  ArrowRight01Icon,
  GitCommitIcon,
  Icon,
  type IconSvgElement,
  TestTube01Icon,
  Tick02Icon,
} from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { barBox, liveWidth, toPercent } from './geometry';
import type {
  StepKind,
  TagTone,
  TimelineStage,
  TimelineState,
  TimelineStep,
  TimelineTag,
} from './types';

export type BarTone = 'model' | 'tool' | 'stage' | 'wait' | 'bad' | 'live';

const EDGE = 'ring-[0.5px] ring-inset';

export const BAR = {
  model: `${EDGE} bg-model ring-model-edge`,
  tool: `${EDGE} bg-tool ring-tool-edge`,
  stage: `${EDGE} bg-stage ring-stage-edge`,
  wait: `${EDGE} bg-wait-soft bg-[repeating-linear-gradient(-62deg,var(--color-wait-soft)_0_5px,transparent_5px_9px)] ring-wait/35`,
  bad: `${EDGE} bg-bad-soft ring-bad/35`,
  live: `${EDGE} bg-linear-to-r from-stage via-run-soft via-70% to-run-soft ring-stage-edge shadow-[2px_0_6px_-1px_var(--color-run)]`,
} as const satisfies Record<BarTone, string>;

const TAG = {
  muted: 'text-muted',
  bad: 'text-bad',
  wait: 'text-wait',
  run: 'text-run',
  good: 'text-ok',
} as const satisfies Record<TagTone, string>;

const KIND = {
  model: { tile: 'model', bar: 'model', icon: AiBrain01Icon },
  tool: { tile: 'tool', bar: 'tool', icon: TestTube01Icon },
  commit: { tile: 'tool', bar: 'tool', icon: GitCommitIcon },
} as const satisfies Record<StepKind, { tile: TileTone; bar: BarTone; icon: IconSvgElement }>;

type Look = { tile: TileTone; bar: BarTone | undefined };

/** A finished row takes the colour of what it is; any other state overrides it. */
const lookOf = (state: TimelineState, done: Look): Look => {
  switch (state) {
    case 'done':
    case 'stopped':
      return done;
    case 'live':
      return { tile: done.tile, bar: 'live' };
    case 'failed':
      return { tile: 'bad', bar: 'bad' };
    case 'waiting':
      return { tile: 'wait', bar: 'wait' };
    case 'todo':
      return { tile: 'todo', bar: undefined };
    default:
      state satisfies never;
      throw new Error('unreachable');
  }
};

/** The row's own tag; without one, a finished span shows its duration. */
export const tagOf = (row: TimelineStage | TimelineStep): TimelineTag | undefined =>
  row.tag ??
  (row.span !== undefined && row.state === 'done'
    ? { text: formatDuration(row.span.end - row.span.start) }
    : undefined);

/** Where a step sits among its stage's steps: a middle one carries the rail on, the last one ends it. */
type Branch = 'middle' | 'last';

type TimelineRowProps = {
  row: TimelineStage | TimelineStep;
  scaleEnd: number;
  selected: boolean;
  onSelect: (id: string) => void;
  /** The seconds the server drew for a live run; a running bar then grows with the timeline's `--now`. */
  now?: number | undefined;
  /** A step's place under its stage, for the tree line. */
  branch?: Branch | undefined;
  /** A stage with steps: whether they show, and the chevron that shows or hides them. */
  fold?: { readonly expanded: boolean; readonly onToggle: () => void } | undefined;
};

const LINE = 'pointer-events-none absolute border-faint opacity-60';

/**
 * The tree line from the stage's number to a step's icon: the rail runs from the tile above down the number's centre, then an arm meets the icon's middle; the last step's corner is rounded.
 * @param props Whether the step is a middle or the last one.
 * @returns The line.
 */
const TreeLine = ({ branch }: { branch: Branch }) =>
  branch === 'last' ? (
    <span
      aria-hidden="true"
      data-tree="elbow"
      className={cn(
        LINE,
        'start-[32.5px] -top-1.75 h-[23.5px] w-[9.5px] rounded-bl-[5px] border-s border-b',
      )}
    />
  ) : (
    <>
      <span
        aria-hidden="true"
        data-tree="rail"
        className={cn(LINE, 'start-[32.5px] -top-1.75 h-8 border-s')}
      />
      <span
        aria-hidden="true"
        data-tree="arm"
        className={cn(LINE, 'start-[33.5px] top-[15.5px] w-[8.5px] border-t')}
      />
    </>
  );

/**
 * The chevron before a stage that shows or hides its steps.
 * @param props The stage's name, whether its steps show, and the toggle.
 * @returns The button.
 */
const Chevron = ({
  label,
  expanded,
  onToggle,
}: {
  label: string;
  expanded: boolean;
  onToggle: () => void;
}) => (
  <button
    type="button"
    aria-expanded={expanded}
    aria-label={`Steps of ${label}`}
    onClick={onToggle}
    className="absolute start-2.5 top-1.5 z-[1] inline-flex size-5 cursor-pointer items-center justify-center rounded-[5px] border-0 bg-transparent p-0 text-muted outline-none hover-fine:hover:bg-hover hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
  >
    <Icon
      icon={ArrowRight01Icon}
      size={14}
      className={cn('motion-safe:transition-transform', expanded && 'rotate-90')}
    />
  </button>
);

/**
 * Where a row's bar and tag sit: fixed for a finished span, growing with `--now` for a running one.
 * @param row The row.
 * @param scaleEnd The axis length.
 * @param now The seconds the server drew for a live run.
 * @returns The bar's style and the tag's left, or undefined when the row has no span.
 */
const placeOf = (
  row: TimelineStage | TimelineStep,
  scaleEnd: number,
  now: number | undefined,
): { bar: { left: string; width: string }; tagLeft: string } | undefined => {
  if (row.span === undefined) return undefined;
  if (row.state === 'live' && now !== undefined) {
    const left = `${toPercent(row.span.start, scaleEnd)}%`;
    const width = liveWidth(row.span.start, scaleEnd, now);
    return { bar: { left, width }, tagLeft: `calc(${left} + ${width})` };
  }
  const box = barBox(row.span.start, row.span.end, scaleEnd);
  return {
    bar: { left: `${box.left}%`, width: `${box.width}%` },
    tagLeft: `${box.left + box.width}%`,
  };
};

/**
 * One row of the waterfall: a stage with its number and, when it has steps, the chevron that folds them; or a step with its icon on the tree line.
 * @param props The row, the axis, the selection, the live seconds, the step's branch and the stage's fold.
 * @returns The row.
 */
export const TimelineRow = ({
  row,
  scaleEnd,
  selected,
  onSelect,
  now,
  branch,
  fold,
}: TimelineRowProps) => {
  const stage = 'steps' in row;
  const look = stage
    ? lookOf(row.state, { tile: 'stage', bar: 'stage' })
    : lookOf(row.state, KIND[row.kind]);
  const mark = stage ? (
    row.number
  ) : (
    <Icon icon={row.state === 'failed' ? Alert02Icon : KIND[row.kind].icon} size={14} />
  );
  const place = placeOf(row, scaleEnd, now);
  const tag = tagOf(row);
  const todo = row.state === 'todo';

  return (
    <li data-state={row.state} className="relative">
      {fold === undefined ? null : (
        <Chevron label={row.label} expanded={fold.expanded} onToggle={fold.onToggle} />
      )}
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => {
          onSelect(row.id);
        }}
        className={cn(
          ROW_BUTTON,
          'grid h-8 grid-cols-[240px_minmax(0,1fr)] items-center gap-x-3 px-2.5 text-start',
          selected ? 'bg-selected' : 'hover-fine:hover:bg-hover',
        )}
      >
        <span
          className={cn(
            'relative flex h-8 min-w-0 items-center gap-2 text-body',
            todo ? 'text-muted' : 'text-ink',
            stage ? 'ps-6' : 'ps-[42px]',
          )}
        >
          {branch === undefined ? null : <TreeLine branch={branch} />}
          <KindTile tone={look.tile}>{mark}</KindTile>
          <span className="truncate">{row.label}</span>
        </span>
        <span className="relative h-8">
          {place !== undefined && look.bar !== undefined && (
            <span
              data-bar={look.bar}
              className={cn('absolute top-2.25 h-3.5 rounded-[4px]', BAR[look.bar])}
              style={place.bar}
            />
          )}
          {tag !== undefined && (
            <span
              data-side={place === undefined ? 'start' : 'after'}
              className={cn(
                'absolute top-1.75 text-meta leading-[18px] whitespace-nowrap tabular-nums',
                place === undefined ? 'start-0 text-muted' : ['ps-1.5', TAG[tag.tone ?? 'muted']],
              )}
              style={place === undefined ? undefined : { left: place.tagLeft }}
            >
              {tag.tone === 'good' ? (
                <Icon icon={Tick02Icon} size={14} className="me-0.5 inline size-3 align-[-2px]" />
              ) : null}
              {tag.text}
            </span>
          )}
        </span>
      </button>
    </li>
  );
};
