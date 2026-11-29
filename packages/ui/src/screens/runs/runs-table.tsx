import {
  type Column,
  formatCents,
  formatDuration,
  type ShownState,
  StatusChip,
  Table,
  Ticket,
} from '#ui/data-display/index';
import { Pagination } from '#ui/navigation/index';

/** One run in the Runs table. */
export type RunRow = {
  readonly id: string;
  /** Already in the viewer's words: "09:44", "Yesterday 14:02", "Nov 3 08:30". */
  readonly started: string;
  /** The short ticket, e.g. "web#13", where it opens, and a note such as "revision 2" or "retry" beside it; an empty label shows a dash. */
  readonly ticket: {
    readonly label: string;
    readonly href?: string | undefined;
    readonly meta?: string | undefined;
  };
  readonly title: string;
  readonly stage: string;
  readonly status: { readonly state: ShownState; readonly label?: string | undefined };
  /** A person's name or email, or the source of a run no person started, e.g. "GitHub issue". */
  readonly startedBy: string;
  /** Left out for a run that has not started. */
  readonly tookSeconds?: number | undefined;
  readonly costCents?: number | undefined;
};

/** Where the table is among its pages. */
export type RunsPage = {
  /** The page on screen, from 1. */
  readonly index: number;
  readonly size: number;
  /** Every run the tab and filters match. */
  readonly total: number;
};

const DASH = '—';
const META = 'text-meta text-muted';

/** How much room the table has: every column, Started by left out, or a phone's title, status and cost. */
export type Fit = 'wide' | 'narrow' | 'phone';

const phoneColumns: readonly Column<RunRow>[] = [
  { id: 'title', header: 'Title', primary: true, cell: (r) => r.title },
  {
    id: 'status',
    header: 'Status',
    width: '112px',
    cell: (r) => <StatusChip size="sm" state={r.status.state} label={r.status.label} />,
  },
  {
    id: 'cost',
    header: 'Cost',
    width: '64px',
    align: 'end',
    cell: (r) => (r.costCents === undefined ? DASH : formatCents(r.costCents)),
  },
];

const columns = (narrow: boolean): readonly Column<RunRow>[] => [
  {
    id: 'started',
    header: 'Started',
    width: narrow ? '96px' : '118px',
    cell: (r) => <span className={META}>{r.started}</span>,
  },
  {
    id: 'ticket',
    header: 'Ticket',
    width: narrow ? '112px' : '156px',
    cell: (r) =>
      r.ticket.label === '' ? (
        <span className={META}>{DASH}</span>
      ) : (
        <span className="flex min-w-0 items-baseline gap-1.5">
          <Ticket
            id={r.ticket.label}
            href={r.ticket.href}
            className={r.ticket.meta === undefined ? undefined : 'shrink-0'}
          />
          {r.ticket.meta === undefined ? null : (
            <span className={`${META} min-w-0 truncate`}>{r.ticket.meta}</span>
          )}
        </span>
      ),
  },
  { id: 'title', header: 'Title', primary: true, cell: (r) => r.title },
  {
    id: 'stage',
    header: 'Stage',
    width: narrow ? '104px' : '124px',
    cell: (r) => <span className={META}>{r.stage}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    width: narrow ? '116px' : '124px',
    cell: (r) => <StatusChip size="sm" state={r.status.state} label={r.status.label} />,
  },
  ...(narrow
    ? []
    : [
        {
          id: 'by',
          header: 'Started by',
          width: '168px',
          cell: (r: RunRow) => <span className={META}>{r.startedBy}</span>,
        },
      ]),
  {
    id: 'took',
    header: 'Took',
    width: '72px',
    align: 'end',
    cell: (r) => (r.tookSeconds === undefined ? DASH : formatDuration(r.tookSeconds)),
  },
  {
    id: 'cost',
    header: 'Cost',
    width: '76px',
    align: 'end',
    cell: (r) => (r.costCents === undefined ? DASH : formatCents(r.costCents)),
  },
];

export type RunsTableProps = {
  rows: readonly RunRow[];
  /** Started by gives way in a narrow window; a phone keeps the title, status and cost. */
  fit: Fit;
  onOpen: (id: string) => void;
  page: RunsPage;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
};

/**
 * The page of runs, newest first, with the pager under it.
 * @param props The rows, the room the table has, the page and the handlers.
 * @returns The table and its pager.
 */
export const RunsTable = ({
  rows,
  fit,
  onOpen,
  page,
  onPageChange,
  onPageSizeChange,
}: RunsTableProps) => (
  <>
    <div className="min-h-0 flex-1 overflow-y-auto px-2">
      <Table
        label="Runs"
        columns={fit === 'phone' ? phoneColumns : columns(fit === 'narrow')}
        rows={rows}
        rowKey={(r) => r.id}
        onSelect={onOpen}
      />
    </div>
    <Pagination
      page={page.index}
      size={page.size}
      total={page.total}
      noun={page.total === 1 ? 'run' : 'runs'}
      onPageChange={onPageChange}
      onSizeChange={onPageSizeChange}
    />
  </>
);
