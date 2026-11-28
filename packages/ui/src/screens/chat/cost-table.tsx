import { formatCents, StatusIcon } from '#ui/data-display/index';
import { cn } from '#ui/styling/index';
import { totalCents } from './text';
import type { CostRow } from './types';

const COST_COLS =
  'relative grid h-8 grid-cols-[14px_64px_74px_minmax(0,1fr)_60px] items-center gap-x-2.5 px-1 text-body text-ink';
const RULE =
  'before:absolute before:inset-x-1 before:top-0 before:border-t before:border-dashed before:border-rule';

/** What each run cost, with the total under a dashed rule. */
export const Costs = ({ rows }: { rows: readonly CostRow[] }) => (
  <div className="flex flex-col">
    {rows.map((row, i) => (
      <div key={row.run} className={cn(COST_COLS, i > 0 && RULE)}>
        <StatusIcon state={row.state} className="size-3.5 [&_svg]:size-3.5" />
        <span className="font-mono text-meta leading-5 text-muted">{row.run}</span>
        <span className="font-mono text-meta leading-5 text-muted">{row.ticket}</span>
        <span className="truncate">{row.text}</span>
        <span className="text-end tabular-nums">{formatCents(row.cents)}</span>
      </div>
    ))}
    <div className={cn(COST_COLS, RULE, 'text-muted')}>
      <span />
      <span>{`${rows.length} runs`}</span>
      <span />
      <span />
      <b className="text-end font-medium text-ink tabular-nums">{formatCents(totalCents(rows))}</b>
    </div>
  </div>
);
