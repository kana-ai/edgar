import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '#ui/button/index';
import { Icon, UnfoldLessIcon, UnfoldMoreIcon } from '#ui/icon/index';
import { cn } from '#ui/styling/index';
import { liveStages, nowShift, roomFor, secondsAt, type Tick, timeScale } from './geometry';
import { BAR, type BarTone, TimelineRow, tagOf } from './timeline-row';
import type { TimelineStage } from './types';

export type RunTimelineProps = {
  stages: readonly TimelineStage[];
  /** Seconds since the run started, for a live run; draws the "now" line. */
  now?: number | undefined;
  selectedKey?: string | undefined;
  onSelect: (id: string) => void;
  className?: string | undefined;
};

const LEGEND = [
  ['model', 'Model'],
  ['tool', 'Tool'],
  ['stage', 'Stage'],
  ['wait', 'Waiting on you'],
  ['bad', 'Failed'],
] as const satisfies readonly (readonly [BarTone, string])[];

/** The latest moment the timeline has to show, with room for every tag after its bar on a track `trackPx` wide. */
const lastSecond = (
  stages: readonly TimelineStage[],
  now: number | undefined,
  trackPx: number | undefined,
): number =>
  stages
    .flatMap((stage) => [stage, ...stage.steps])
    .reduce((last, row) => {
      if (row.span === undefined) return last;
      const tag = tagOf(row);
      return Math.max(
        last,
        tag === undefined ? row.span.end : roomFor(row.span.end, tag.text, trackPx),
      );
    }, now ?? 0);

/** What a row takes before its track: 10px padding, 240px labels and a 12px gap, plus 10px padding after. */
const TRACK_INSET_PX = 272;

/**
 * Measures the bars' track, so the axis leaves room for every tag however narrow the timeline is drawn.
 * @param box The timeline.
 * @returns The track's width in pixels, undefined until it is measured.
 */
const useTrack = (box: RefObject<HTMLDivElement | null>): number | undefined => {
  const [track, setTrack] = useState<number>();
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setTrack(Math.max(entry.contentRect.width - TRACK_INSET_PX, 120));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [box]);
  return track;
};

const tickLabelClass = (i: number, count: number): string => {
  if (i === 0) return '';
  return i === count - 1 ? '-translate-x-full' : '-translate-x-1/2';
};

const Axis = ({ ticks }: { ticks: readonly Tick[] }) => (
  <div aria-hidden="true" className="grid h-6 grid-cols-[240px_minmax(0,1fr)] gap-x-3 px-2.5">
    <span />
    <span className="relative">
      {ticks.map((tick, i) => (
        <span
          key={tick.at}
          className={cn(
            'absolute top-1 text-[11px] leading-4 whitespace-nowrap text-muted tabular-nums',
            tickLabelClass(i, ticks.length),
          )}
          style={{ left: `${tick.percent}%` }}
        >
          {tick.label}
        </span>
      ))}
    </span>
  </div>
);

/**
 * Moves a live run's now line and running bars every frame: it writes the seconds since the run started to `--now` on the timeline, which the line's transform and the bars' widths read, so nothing redraws; the axis redraws only when it must grow. With reduced motion the value steps once a second.
 * @param box The timeline element that holds `--now`.
 * @param from Seconds since the run started when the page was drawn, or undefined for a run that is not live.
 * @param endAt The axis length a moment needs.
 * @returns The seconds the axis is drawn for.
 */
function useNow(
  box: RefObject<HTMLDivElement | null>,
  from: number | undefined,
  endAt: (now: number) => number,
): number | undefined {
  const [shown, setShown] = useState({ from, now: from });
  const measure = useRef(endAt);
  useLayoutEffect(() => {
    measure.current = endAt;
  });
  useLayoutEffect(() => {
    const el = box.current;
    if (from === undefined || el === null) return undefined;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const origin = performance.now();
    let end = measure.current(from);
    let checked = Math.floor(from);
    let frame = 0;
    const draw = (time: number) => {
      const now = secondsAt(from, time - origin, reduced);
      el.style.setProperty('--now', String(now));
      if (Math.floor(now) > checked) {
        checked = Math.floor(now);
        const next = measure.current(now);
        if (next !== end) {
          end = next;
          setShown({ from, now });
        }
      }
      frame = requestAnimationFrame(draw);
    };
    draw(origin);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [box, from]);
  if (from === undefined) return undefined;
  return shown.from === from && shown.now !== undefined ? shown.now : from;
}

/** The stages whose steps are hidden, with the toggles of one stage and of all. */
function useFolds(stages: readonly TimelineStage[]) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const foldable = stages.filter((stage) => stage.steps.length > 0);
  return {
    folded,
    foldable: foldable.length > 0,
    allOpen: foldable.every((stage) => !folded.has(stage.id)),
    toggle: (id: string) => {
      setFolded((current) => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    },
    setAll: (open: boolean) => {
      setFolded(open ? new Set() : new Set(foldable.map((stage) => stage.id)));
    },
  };
}

/**
 * The rows in order: each stage, then its steps unless it is folded.
 * @param props The stages, the axis, the selection, the live seconds and the folds.
 * @returns The rows.
 */
const Rows = ({
  stages,
  scaleEnd,
  now,
  selectedKey,
  onSelect,
  folds,
}: {
  stages: readonly TimelineStage[];
  scaleEnd: number;
  now: number | undefined;
  selectedKey: string | undefined;
  onSelect: (id: string) => void;
  folds: ReturnType<typeof useFolds>;
}) =>
  stages.flatMap((stage) => {
    const expanded = !folds.folded.has(stage.id);
    const common = { scaleEnd, now, onSelect };
    return [
      <TimelineRow
        key={stage.id}
        {...common}
        row={stage}
        selected={stage.id === selectedKey}
        fold={
          stage.steps.length === 0
            ? undefined
            : {
                expanded,
                onToggle: () => {
                  folds.toggle(stage.id);
                },
              }
        }
      />,
      ...(expanded ? stage.steps : []).map((step, i) => (
        <TimelineRow
          key={step.id}
          {...common}
          row={step}
          selected={step.id === selectedKey}
          branch={i === stage.steps.length - 1 ? 'last' : 'middle'}
        />
      )),
    ];
  });

/** The run waterfall: numbered stages that fold their steps, bars on one time axis; a live run's now line and running bars move every frame. */
export const RunTimeline = ({
  stages: drawn,
  now: drawnNow,
  selectedKey,
  onSelect,
  className,
}: RunTimelineProps) => {
  const box = useRef<HTMLDivElement>(null);
  const track = useTrack(box);
  const now = useNow(
    box,
    drawnNow,
    (at) => timeScale(lastSecond(liveStages(drawn, at), at, track)).end,
  );
  const stages = liveStages(drawn, now);
  const scale = timeScale(lastSecond(stages, now, track));
  const folds = useFolds(drawn);
  return (
    <div ref={box} className={cn('flex flex-1 flex-col', className)}>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        {folds.foldable ? (
          <Button
            variant="quiet"
            className="-ms-1 text-muted"
            startIcon={<Icon icon={folds.allOpen ? UnfoldLessIcon : UnfoldMoreIcon} size={14} />}
            onClick={() => {
              folds.setAll(!folds.allOpen);
            }}
          >
            {folds.allOpen ? 'Collapse all' : 'Expand all'}
          </Button>
        ) : (
          <span />
        )}
        <ul aria-label="Legend" className="m-0 flex list-none gap-3.5 p-0 text-meta text-muted">
          {LEGEND.map(([tone, label]) => (
            <li key={tone} className="inline-flex items-center gap-1.5">
              <span className={cn('inline-block h-2 w-2.5 rounded-[2px]', BAR[tone])} />
              {label}
            </li>
          ))}
        </ul>
      </div>
      {/* Grows to the panel's height so the dashed grid runs to the bottom; clipped sideways so the now line never widens it. */}
      <div className="relative flex-1 overflow-x-clip">
        <Axis ticks={scale.ticks} />
        <ol aria-label="Stages and steps" className="m-0 list-none p-0">
          <Rows
            stages={drawn}
            scaleEnd={scale.end}
            now={drawnNow}
            selectedKey={selectedKey}
            onSelect={onSelect}
            folds={folds}
          />
        </ol>
        {/* Over the track column only: 10px row padding + 240px labels + 12px gap. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute start-[262px] end-2.5 top-6 bottom-0"
        >
          {scale.ticks.map((tick) => (
            <span
              key={tick.at}
              className="absolute inset-y-0 border-s border-dashed border-grid"
              style={{ left: `${tick.percent}%` }}
            />
          ))}
          {drawnNow !== undefined && (
            <span
              className="absolute -top-6 bottom-0 start-0 w-full will-change-transform"
              style={{ transform: nowShift(scale.end, drawnNow) }}
            >
              <span
                data-now
                className="absolute inset-y-0 start-0 -ms-[0.75px] w-[1.5px] bg-now before:absolute before:top-0 before:-start-[2.25px] before:size-1.5 before:rounded-full before:bg-now"
              />
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
