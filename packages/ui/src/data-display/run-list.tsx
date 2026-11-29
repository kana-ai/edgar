import { cn } from '#ui/styling/index';
import { formatCents, formatDuration } from './format';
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
  /** The second column: the question, the stage, or why it stopped. */
  detail: string;
  /** Shown only on rows that need a person, e.g. { state: 'waiting', label: 'Question' }. */
  chip?: { state: ShownState; label?: string | undefined } | undefined;
  who: string;
  stage: { current: number; total: number };
  costCents: number;
  elapsedSeconds: number;
};

export type RunListProps = {
  /** Names the list for screen readers, e.g. "Waiting on you". */
  label: string;
  items: readonly RunListItem[];
  selectedKey?: string | undefined;
  onSelect: (key: string) => void;
  className?: string | undefined;
};

/** The Home rows: one line per run, dashed rules between rows only; the title is the row's button, stretched over the row, so a linked ticket sits above it as its own link. */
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
          <span className="min-w-0 flex-1 truncate text-muted">{item.detail}</span>
          {item.chip !== undefined && (
            <StatusChip state={item.chip.state} label={item.chip.label} />
          )}
          <span className="w-21 shrink-0 truncate text-meta text-muted">{item.who}</span>
          <span className="w-7 shrink-0 text-end text-meta text-muted">
            {item.stage.current}/{item.stage.total}
          </span>
          <span className="w-13 shrink-0 text-end text-meta text-muted">
            {formatCents(item.costCents)}
          </span>
          <span className="w-14 shrink-0 text-end text-meta whitespace-nowrap text-muted">
            {formatDuration(item.elapsedSeconds)}
          </span>
        </li>
      ))}
    </ul>
  );
};
