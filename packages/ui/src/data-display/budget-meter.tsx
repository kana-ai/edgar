import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';

export type MeterTone = 'normal' | 'warn' | 'bad';

export type BudgetMeterProps = {
  /** "Today", "This month". */
  label: string;
  /** The spend, already formatted: "$41.20". */
  value: string;
  /** The faint tail after the value: "of $150". */
  limit: string;
  /** Share of the limit spent, 0 to 1; left out, the meter has no bar. */
  spent?: number | undefined;
  /** The estimated part of `spent`, 0 to 1, hatched at the bar's end. */
  estimate?: number | undefined;
  tone?: MeterTone | undefined;
  /** One muted line under the bar. */
  note: ReactNode;
  className?: string | undefined;
};

const FILL = { normal: 'bg-ink', warn: 'bg-wait', bad: 'bg-bad' } as const satisfies Record<
  MeterTone,
  string
>;

const HATCH = {
  normal: 'bg-[repeating-linear-gradient(-62deg,var(--color-ink)_0_2px,transparent_2px_4px)]',
  warn: 'bg-[repeating-linear-gradient(-62deg,var(--color-wait)_0_2px,transparent_2px_4px)]',
  bad: 'bg-[repeating-linear-gradient(-62deg,var(--color-bad)_0_2px,transparent_2px_4px)]',
} as const satisfies Record<MeterTone, string>;

const clamp = (n: number): number => Math.min(Math.max(n, 0), 1);

/** One budget limit beside its spend: the figure, a 4px bar with the estimate hatched, a note. */
export const BudgetMeter = ({
  label,
  value,
  limit,
  spent,
  estimate = 0,
  tone = 'normal',
  note,
  className,
}: BudgetMeterProps) => {
  const whole = clamp(spent ?? 0);
  const guessed = Math.min(clamp(estimate), whole);
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <span className="text-meta text-muted">{label}</span>
      <span
        className={cn(
          'text-[20px] leading-7 font-medium tracking-[-0.01em] tabular-nums',
          tone === 'bad' ? 'text-bad' : 'text-ink',
        )}
      >
        {value}
        <span className="ms-0.5 text-body font-normal tracking-normal text-muted">{limit}</span>
      </span>
      {spent === undefined ? (
        <span aria-hidden="true" className="h-1" />
      ) : (
        <span className="relative h-1 overflow-hidden rounded-[2px] bg-wash">
          <meter
            className="sr-only"
            aria-label={label}
            aria-valuetext={`${value} ${limit}`}
            min={0}
            max={100}
            value={Math.round(spent * 100)}
          />
          <i
            aria-hidden="true"
            className={cn('absolute inset-y-0 left-0 rounded-[2px]', FILL[tone])}
            style={{ width: `${(whole - guessed) * 100}%` }}
          />
          {guessed > 0 ? (
            <i
              aria-hidden="true"
              className={cn('absolute inset-y-0', HATCH[tone])}
              style={{ left: `${(whole - guessed) * 100}%`, width: `${guessed * 100}%` }}
            />
          ) : null}
        </span>
      )}
      <span className="truncate text-meta text-muted">{note}</span>
    </div>
  );
};
