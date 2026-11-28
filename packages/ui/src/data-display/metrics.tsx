import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';

export type Metric = {
  label: string;
  value: ReactNode;
  /** The faint tail after the value, e.g. "of $12" or "· 1 sent back". */
  suffix?: ReactNode | undefined;
  tone?: 'bad' | undefined;
};

export type MetricsProps = {
  items: readonly Metric[];
  className?: string | undefined;
};

/** The tile row at the top of a run: equal columns split by thin vertical rules. */
export const Metrics = ({ items, className }: MetricsProps) => (
  <dl className={cn('m-0 grid auto-cols-fr grid-flow-col', className)}>
    {items.map((item) => (
      <div
        key={item.label}
        className="min-w-0 border-s border-line px-4 py-0.5 first:border-s-0 first:ps-0"
      >
        <dt className="text-meta text-muted">{item.label}</dt>
        <dd
          className={cn(
            'm-0 mt-0.5 truncate text-section font-medium tabular-nums',
            item.tone === 'bad' ? 'text-bad' : 'text-ink',
          )}
        >
          {item.value}
          {item.suffix !== undefined && (
            <span className="ms-1 text-meta font-normal text-muted">{item.suffix}</span>
          )}
        </dd>
      </div>
    ))}
  </dl>
);
