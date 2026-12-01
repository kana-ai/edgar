import { cn } from '#ui/styling/index';

export type Bar = {
  readonly key: string;
  /** Names the bar for screen readers, e.g. "Wed, Nov 25". */
  readonly label: string;
  readonly value: number;
  /** The part of `value` that is still an estimate; drawn hatched at the top of the bar. */
  readonly estimate?: number | undefined;
  /** A short note above the bar, e.g. "Limit reached". */
  readonly note?: string | undefined;
  /** Today's bar, drawn in the run color and named in the legend. */
  readonly today?: boolean | undefined;
};

export type AxisLabel = { readonly index: number; readonly label: string };

export type BarChartProps = {
  /** The visible caption, e.g. "Spend per day, US dollars". */
  caption: string;
  bars: readonly Bar[];
  /** The value at the top of the plot. */
  max: number;
  /** Values that get a gridline and a label on the left. */
  ticks: readonly number[];
  /** Labels under chosen bars, e.g. the first of each week. */
  axis: readonly AxisLabel[];
  /** The columns the plot keeps, more than the bars when later periods have yet to come, so the first of a month is not one bar across the plot; the bars by default. */
  slots?: number | undefined;
  /** A bar's value in words, for screen readers. */
  format: (value: number) => string;
  /** A tick's label, e.g. "$40". */
  formatTick: (value: number) => string;
  limit?: { readonly value: number; readonly label: string } | undefined;
  selectedKey?: string | undefined;
  /** Makes each bar a button that opens its own detail. */
  onSelect?: ((key: string) => void) | undefined;
  /** The plot's height in pixels. */
  height?: number | undefined;
  className?: string | undefined;
};

const SERIES = 'bg-ink/48';
const HATCH =
  'bg-[repeating-linear-gradient(-62deg,color-mix(in_srgb,var(--color-ink)_48%,transparent)_0_2px,transparent_2px_5px)] inset-ring inset-ring-ink/48';

const pct = (value: number, max: number): string => `${Math.min(value / max, 1) * 100}%`;

/** A bar's value in words: "$41.20, $3.25 of it estimated". */
export const describeValue = (bar: Bar, format: (value: number) => string): string =>
  bar.estimate
    ? `${format(bar.value)}, ${format(bar.estimate)} of it estimated`
    : format(bar.value);

/**
 * Names the marks the plot draws: today's bar, settled and estimated parts when a bar has an estimate, and the limit line with its value, kept here so no bar's note can cover it.
 * @param props Which of the marks the plot draws, and the limit's label.
 * @returns The legend.
 */
const Legend = ({
  limit,
  today,
  estimate,
}: {
  limit: string | undefined;
  today: boolean;
  estimate: boolean;
}) => (
  <span aria-hidden="true" className="flex flex-wrap gap-x-3.5 gap-y-1 text-meta text-muted">
    {today ? (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <i className="h-2 w-2.5 rounded-[2px] bg-run" />
        Today
      </span>
    ) : null}
    {estimate ? (
      <>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <i className={cn('h-2 w-2.5 rounded-[2px]', SERIES)} />
          Settled
        </span>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <i className={cn('h-2 w-2.5 rounded-[2px]', HATCH)} />
          Estimate, still running
        </span>
      </>
    ) : null}
    {limit === undefined ? null : (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <i className="w-2.5 border-t-[1.5px] border-dashed border-ink/62" />
        {limit}
      </span>
    )}
  </span>
);

const Column = ({ bar, max, selected }: { bar: Bar; max: number; selected: boolean }) => (
  <>
    {bar.note === undefined ? null : (
      <span
        className="absolute left-1/2 z-3 -translate-x-1/2 bg-panel px-1 text-[11px] leading-3.5 whitespace-nowrap text-text"
        style={{ bottom: `calc(${pct(bar.value, max)} + 4px)` }}
      >
        {bar.note}
      </span>
    )}
    <span
      className={cn(
        'relative w-full rounded-t-[3px] rounded-b-[1px]',
        selected ? 'bg-ink' : bar.today === true ? 'bg-run' : SERIES,
        bar.estimate === bar.value && 'bg-transparent',
      )}
      style={{ height: bar.value > 0 ? `max(${pct(bar.value, max)}, 1px)` : 0 }}
    >
      {bar.estimate ? (
        <em
          className={cn('absolute inset-x-0 top-0 rounded-t-[3px]', HATCH)}
          style={{ height: `${(bar.estimate / bar.value) * 100}%` }}
        />
      ) : null}
    </span>
  </>
);

/** A bar per period, one neutral hue: estimates hatched, a dashed limit line, tabular axes; a bar's note may rise above the plot, so the caption leaves it room. */
export const BarChart = ({
  caption,
  bars,
  max,
  ticks,
  axis,
  format,
  formatTick,
  limit,
  selectedKey,
  onSelect,
  slots = bars.length,
  height = 150,
  className,
}: BarChartProps) => (
  <figure className={cn('relative m-0 grid grid-cols-[44px_minmax(0,1fr)] gap-x-2', className)}>
    <figcaption
      className={cn(
        'col-span-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-meta',
        bars.some((bar) => bar.note !== undefined) ? 'mb-5' : 'mb-2',
      )}
    >
      <span className="font-medium text-text">{caption}</span>
      <Legend
        limit={limit?.label}
        today={bars.some((bar) => bar.today === true)}
        estimate={bars.some((bar) => (bar.estimate ?? 0) > 0)}
      />
    </figcaption>
    <div aria-hidden="true" className="relative" style={{ height }}>
      {ticks.map((tick) => (
        <span
          key={tick}
          className="absolute right-0 translate-y-1/2 text-[11px] leading-3.5 text-muted"
          style={{ bottom: pct(tick, max) }}
        >
          {formatTick(tick)}
        </span>
      ))}
    </div>
    <div className="relative" style={{ height }}>
      {ticks.map((tick) => (
        <span
          key={tick}
          aria-hidden="true"
          className="absolute inset-x-0 border-t border-dashed border-grid"
          style={{ bottom: pct(tick, max) }}
        />
      ))}
      {limit === undefined ? null : (
        <span
          aria-hidden="true"
          className="absolute inset-x-0 z-2 border-t-[1.5px] border-dashed border-ink/62"
          style={{ bottom: pct(limit.value, max) }}
        />
      )}
      <div className="absolute inset-0 flex items-end gap-[clamp(2px,0.4%,5px)]">
        {bars.map((bar) =>
          onSelect === undefined ? (
            <span
              key={bar.key}
              aria-hidden="true"
              className="relative flex h-full min-w-0 flex-1 items-end"
            >
              <Column bar={bar} max={max} selected={bar.key === selectedKey} />
            </span>
          ) : (
            <button
              key={bar.key}
              type="button"
              /* The note is visible inside the button, so its name carries it too. */
              aria-label={`${bar.label}, ${describeValue(bar, format)}${bar.note === undefined ? '' : `, ${bar.note}`}`}
              aria-pressed={bar.key === selectedKey}
              onClick={() => {
                onSelect(bar.key);
              }}
              className="relative flex h-full min-w-0 flex-1 cursor-pointer items-end rounded-t-[3px] border-0 bg-transparent p-0 outline-none hover-fine:hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
            >
              <Column bar={bar} max={max} selected={bar.key === selectedKey} />
            </button>
          ),
        )}
        {Array.from({ length: slots - bars.length }, (_unused, index) => (
          <span key={`slot-${String(index)}`} aria-hidden="true" className="min-w-0 flex-1" />
        ))}
      </div>
    </div>
    <div aria-hidden="true" className="relative col-start-2 mt-1.5 h-4.5">
      {axis.map(({ index, label }) => (
        <span
          key={index}
          className="absolute top-0 -translate-x-1/2 text-[11px] leading-3.5 whitespace-nowrap text-muted"
          style={{ left: `${((index + 0.5) / slots) * 100}%` }}
        >
          {label}
        </span>
      ))}
    </div>
    {onSelect === undefined ? (
      <div className="sr-only">
        <table>
          <caption>{caption}</caption>
          <tbody>
            {bars.map((bar) => (
              <tr key={bar.key}>
                <th scope="row">{bar.label}</th>
                <td>{describeValue(bar, format)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : null}
  </figure>
);
