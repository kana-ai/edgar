import { type Column, formatCents, StatusChip, Table, Ticket } from '#ui/data-display/index';
import { Pagination } from '#ui/navigation/index';
import { cn } from '#ui/styling/index';
import type { RunCost, RunsView } from '#ui/screens/usage/types';
import { Estimate, Foot, MUTED, maxOf, Share } from './cells';
import { LiveRunsTable } from './live-runs-table';

const runColumns = (narrow: boolean, max: number): readonly Column<RunCost>[] => [
  {
    id: 'ticket',
    header: 'Ticket',
    width: '156px',
    cell: (r) => <Ticket id={r.ticket} href={r.href} />,
  },
  { id: 'title', header: 'Title', primary: true, cell: (r) => r.title },
  ...(narrow
    ? []
    : [
        {
          id: 'by',
          header: 'Started by',
          width: '148px',
          cell: (r: RunCost) => <span className={MUTED}>{r.startedBy}</span>,
        },
      ]),
  {
    id: 'status',
    header: 'Status',
    width: '116px',
    cell: (r) => <StatusChip size="sm" state={r.status.state} label={r.status.label} />,
  },
  ...(narrow
    ? []
    : [
        {
          id: 'tokens',
          header: 'Tokens in / out',
          width: '128px',
          cell: (r: RunCost) => <span className={MUTED}>{r.tokens}</span>,
        },
        {
          id: 'share',
          header: 'Share',
          width: '132px',
          cell: (r: RunCost) => <Share cents={r.cents} max={max} />,
        },
      ]),
  {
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
  },
];

export type RunsTableProps = {
  view: RunsView;
  narrow: boolean;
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
  narrow,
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
            columns={runColumns(narrow, maxOf(view.rows))}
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
