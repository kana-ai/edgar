import { type Column, formatCents, StatusChip, Table, Ticket } from '#ui/data-display/index';
import { Pagination } from '#ui/navigation/index';
import type { Fit } from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import type { RunCost, RunsView } from '#ui/screens/usage/types';
import { Estimate, Foot, MUTED } from './cells';
import { LiveRunsTable } from './live-runs-table';

const costColumn: Column<RunCost> = {
  id: 'cost',
  header: 'Cost',
  width: '100px',
  align: 'end',
  cell: (r) =>
    r.estimate ? (
      <Estimate cents={r.cents} />
    ) : (
      <span className={cn(r.overLimit && 'text-bad')}>{formatCents(r.cents)}</span>
    ),
};

const statusColumn = (width: string): Column<RunCost> => ({
  id: 'status',
  header: 'Status',
  width,
  cell: (r) => <StatusChip size="sm" state={r.status.state} label={r.status.label} />,
});

const titleColumn: Column<RunCost> = {
  id: 'title',
  header: 'Title',
  primary: true,
  cell: (r) => r.title,
};

const sideColumns = (narrow: boolean): readonly Column<RunCost>[] => [
  {
    id: 'card',
    header: 'Card',
    width: '156px',
    cell: (r) => (
      <span className="flex min-w-0 items-baseline gap-1.5">
        <Ticket
          id={r.card}
          href={r.href}
          className={r.note === undefined ? undefined : 'shrink-0'}
        />
        {r.note === undefined ? null : (
          <span className={cn(MUTED, 'min-w-0 truncate')}>{r.note}</span>
        )}
      </span>
    ),
  },
  titleColumn,
  ...(narrow
    ? []
    : [
        {
          id: 'project',
          header: 'Project',
          width: '128px',
          cell: (r: RunCost) => <span className={MUTED}>{r.project}</span>,
        },
        {
          id: 'started',
          header: 'Started',
          width: '120px',
          cell: (r: RunCost) => <span className={MUTED}>{r.started}</span>,
        },
      ]),
  statusColumn('168px'),
  ...(narrow
    ? []
    : [
        {
          id: 'tokens',
          header: 'Tokens in / out',
          width: '128px',
          cell: (r: RunCost) => <span className={MUTED}>{r.tokens}</span>,
        },
      ]),
  costColumn,
];

/**
 * Picks the columns for the room the table has: a phone keeps the title, status and cost.
 * @param fit How much room the table has.
 * @returns The columns.
 */
const runColumns = (fit: Fit): readonly Column<RunCost>[] =>
  fit === 'phone'
    ? [titleColumn, statusColumn('128px'), { ...costColumn, width: '80px' }]
    : sideColumns(fit === 'narrow');

export type RunsTableProps = {
  view: RunsView;
  /** How much room the table has. */
  fit: Fit;
  /** The settled and estimated parts of today, for the live footer. */
  todayCents: number;
  todayEstimateCents: number;
  /** The run whose panel is open. */
  selectedTicket?: string | undefined;
  onOpenRun: (ticket: string) => void;
  /** Moves to a page of runs, or shows another number per page from the first. */
  onRunsPage: (page: number, size: number) => void;
};

export const RunsCostTable = ({
  view,
  fit,
  todayCents,
  todayEstimateCents,
  selectedTicket,
  onOpenRun,
  onRunsPage,
}: RunsTableProps) => {
  switch (view.kind) {
    case 'top':
      return (
        <>
          <Table
            label="Spend by run"
            columns={runColumns(fit)}
            rows={view.rows}
            rowKey={(r) => r.ticket}
            selectedKey={selectedTicket}
            onSelect={onOpenRun}
          />
          <Pagination
            page={view.page.index}
            size={view.page.size}
            total={view.page.total}
            noun={view.page.total === 1 ? 'run' : 'runs'}
            onPageChange={(page) => {
              onRunsPage(page, view.page.size);
            }}
            onSizeChange={(size) => {
              onRunsPage(1, size);
            }}
            className="ps-2.5 pe-0"
          />
          {view.rows.some((row) => row.estimate) && (
            <Foot>≈ still running, settles when the stage ends</Foot>
          )}
        </>
      );
    case 'live':
      return (
        <LiveRunsTable
          view={view}
          todayCents={todayCents}
          todayEstimateCents={todayEstimateCents}
        />
      );
    default:
      view satisfies never;
      throw new Error('unreachable');
  }
};
