import { cn } from '#ui/styling/index';
import { formatCents } from './format';
import { DASHED_RULE } from './rules';
import { type ShownState, StatusIcon } from './status';

export type HistoryRun = {
  /** The run's name, e.g. "revision 2" or "API-29", never a piece of its id. */
  id: string;
  /** The run's page; with it the name is a link. */
  href?: string | undefined;
  state: ShownState;
  title: string;
  /** Left out for a person who may not see costs. */
  costCents?: number | undefined;
  /** The second line, e.g. "Mon 10:12 · failed at Checks". */
  detail: string;
  /** The list key when one run shows more than once, e.g. as two review rounds. */
  key?: string | undefined;
  /** A run still working shows its cost so far as "≈ $0.71". */
  approximate?: boolean | undefined;
};

export type RunHistoryProps = {
  /** Newest first. */
  runs: readonly HistoryRun[];
  /** Names the list for screen readers; "Runs of this ticket" by default. */
  label?: string | undefined;
  className?: string | undefined;
};

/** Every run of one ticket, newest first, with its state, cost and second line. */
export const RunHistory = ({ runs, label = 'Runs of this ticket', className }: RunHistoryProps) => (
  <ol aria-label={label} className={cn('m-0 list-none p-0', className)}>
    {runs.map((run, i) => (
      <li
        key={run.key ?? run.id}
        className={cn(
          'relative flex flex-col gap-0.5 py-2.5 tabular-nums',
          i > 0 && DASHED_RULE,
          i > 0 && 'before:inset-x-0',
        )}
      >
        <div className="flex items-center gap-2 text-body text-ink">
          <StatusIcon state={run.state} />
          {run.href === undefined ? (
            <span className="font-mono text-meta text-muted">{run.id}</span>
          ) : (
            <a
              href={run.href}
              className="rounded-[4px] font-mono text-meta text-muted no-underline outline-none hover-fine:hover:text-ink hover-fine:hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              {run.id}
            </a>
          )}
          <span className="min-w-0 flex-1 truncate">{run.title}</span>
          {run.costCents === undefined ? null : (
            <span className="text-meta text-muted">
              {run.approximate === true ? '≈ ' : ''}
              {formatCents(run.costCents)}
            </span>
          )}
        </div>
        <p className="m-0 ps-6 text-meta text-muted">{run.detail}</p>
      </li>
    ))}
  </ol>
);
