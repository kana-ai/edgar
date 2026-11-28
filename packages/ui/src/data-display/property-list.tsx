import type { ReactNode } from 'react';
import { cn } from '#ui/styling/index';

export type Property = { label: string; value: ReactNode };

export type PropertyListProps = {
  items: readonly Property[];
  className?: string | undefined;
};

/** Label and value rows, as in the step details panel: Ran on, Started, Took, Tokens, Cost. */
export const PropertyList = ({ items, className }: PropertyListProps) => (
  <dl className={cn('m-0 grid grid-cols-[76px_minmax(0,1fr)] gap-y-0.5', className)}>
    {items.map((item) => (
      <div key={item.label} className="contents">
        <dt className="flex min-h-7 items-center text-meta text-muted">{item.label}</dt>
        <dd className="m-0 flex min-h-7 min-w-0 items-center gap-1.5 text-body text-ink tabular-nums">
          {item.value}
        </dd>
      </div>
    ))}
  </dl>
);
