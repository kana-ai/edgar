import { Button } from '#ui/button/index';
import { cn } from '#ui/styling/index';
import { DASHED_RULE, ruledAt } from './rules';
import { type ShownState, StatusChip, StatusIcon } from './status';
import { ROW_TARGET } from './table';
import { Ticket } from './ticket';

export type RunListItem = {
  /** The run's key; the ticket id may repeat across runs. */
  key: string;
  state: ShownState;
  ticket: string;
  /** Where the ticket opens in its tracker, in a new tab, above the row's own click. */
  ticketHref?: string | undefined;
  title: string;
  /** What the run does, waits for or came to: "Answer a question", "Implement · stage 4 of 9", "Merged". */
  what?: string | undefined;
  /** Draws `what` as a chip in this state, as for a finished run's outcome; the state's own word when `what` is left out. */
  whatState?: ShownState | undefined;
  /** The muted words after it: "waiting 12 min", "PR #482 · revision 2", why a run stopped. */
  sub?: string | undefined;
  /** How far a running run is through its stages, from 0 to 1. */
  progress?: number | undefined;
  /** Names a button that opens the run for what the person does there: "Answer", "Open". */
  action?: string | undefined;
  /** The right edge: "31 min · $1.80", "8 min", "17:58". */
  end: string;
};

export type RunListProps = {
  /** Names the list for screen readers, e.g. "Waiting on you". */
  label: string;
  items: readonly RunListItem[];
  selectedKey?: string | undefined;
  onSelect: (key: string) => void;
  className?: string | undefined;
};

/** The Home rows: one line per run, with what it does or came to, a muted note, a progress bar while it runs, a button named for the next step and a time at the end; the title is the row's button, stretched over the row, so a linked ticket and the action sit above it. */
export const RunList = ({ label, items, selectedKey, onSelect, className }: RunListProps) => {
  const selectedIndex = items.findIndex((item) => item.key === selectedKey);
  return (
    <ul aria-label={label} className={cn('m-0 list-none p-0', className)}>
      {items.map((item, i) => (
        <li
          key={item.key}
          data-ruled={ruledAt(i, selectedIndex) || undefined}
          className={cn(
            'relative flex h-10 items-center gap-2.5 rounded-control px-3 text-body text-ink tabular-nums',
            ruledAt(i, selectedIndex) && DASHED_RULE,
            i === selectedIndex ? 'bg-selected' : 'hover-fine:hover:bg-hover',
          )}
        >
          <StatusIcon state={item.state} />
          <Ticket id={item.ticket} href={item.ticketHref} className="w-36 shrink-0" />
          <button
            type="button"
            aria-current={i === selectedIndex || undefined}
            onClick={() => {
              onSelect(item.key);
            }}
            className={cn(ROW_TARGET, 'w-auto max-w-75 shrink-0 text-body text-ink')}
          >
            {item.title}
          </button>
          {item.whatState === undefined ? (
            <span className="shrink-0 font-medium text-ink">{item.what}</span>
          ) : (
            <StatusChip state={item.whatState} label={item.what} className="shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate text-meta text-muted">{item.sub}</span>
          {item.progress === undefined ? null : (
            <span
              aria-hidden="true"
              className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-wash"
            >
              <i
                className="block h-full rounded-full bg-run"
                style={{ width: `${Math.min(Math.max(item.progress, 0), 1) * 100}%` }}
              />
            </span>
          )}
          {item.action === undefined ? null : (
            <Button
              aria-label={`${item.action} ${item.title}`}
              onClick={() => {
                onSelect(item.key);
              }}
              className="z-1"
            >
              {item.action}
            </Button>
          )}
          <span className="w-24 shrink-0 text-end text-meta whitespace-nowrap text-muted">
            {item.end}
          </span>
        </li>
      ))}
    </ul>
  );
};
