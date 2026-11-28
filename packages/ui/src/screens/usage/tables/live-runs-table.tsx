import { type Column, formatCents, StatusChip, Table, Ticket } from '#ui/data-display/index';
import type { LiveRun, RunsView } from '#ui/screens/usage/types';
import { DASH, Estimate, Foot, MUTED } from './cells';

const liveColumns: readonly Column<LiveRun>[] = [
  {
    id: 'ticket',
    header: 'Ticket',
    width: '92px',
    cell: (r) => <Ticket id={r.ticket} />,
  },
  {
    id: 'title',
    header: 'Title',
    primary: true,
    cell: (r) => (r.ticket === '' ? <span className={MUTED}>{r.title}</span> : r.title),
  },
  {
    id: 'stage',
    header: 'Stage',
    width: '162px',
    cell: (r) => <span className={MUTED}>{r.stage}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    width: '120px',
    cell: (r) =>
      r.ticket === '' ? null : (
        <StatusChip size="sm" state={r.status.state} label={r.status.label} />
      ),
  },
  {
    id: 'settled',
    header: 'Settled',
    width: '102px',
    align: 'end',
    cell: (r) => formatCents(r.settledCents),
  },
  {
    id: 'estimate',
    header: 'Estimate',
    width: '102px',
    align: 'end',
    cell: (r) =>
      r.estimateCents > 0 ? (
        <Estimate cents={r.estimateCents} />
      ) : (
        <span className="text-muted">{DASH}</span>
      ),
  },
  {
    id: 'today',
    header: 'Today',
    width: '102px',
    align: 'end',
    cell: (r) => {
      const total = r.settledCents + r.estimateCents;
      return r.estimateCents > 0 ? <Estimate cents={total} /> : formatCents(total);
    },
  },
];

export type LiveRunsTableProps = {
  view: Extract<RunsView, { kind: 'live' }>;
  /** The settled and estimated parts of today, for the footer. */
  todayCents: number;
  todayEstimateCents: number;
};

/** Today's runs, settled and estimated apart, closing on the settled runs not listed. */
export const LiveRunsTable = ({ view, todayCents, todayEstimateCents }: LiveRunsTableProps) => {
  /* The settled runs not listed share one closing row; an empty ticket marks it. */
  const rest: LiveRun = {
    ticket: '',
    title: `${view.rest.count} more runs, all settled`,
    stage: '',
    status: { state: 'succeeded' },
    settledCents: view.rest.cents,
    estimateCents: 0,
  };
  return (
    <>
      <Table
        label="Spend by run today"
        columns={liveColumns}
        rows={[...view.rows, rest]}
        rowKey={(r) => r.ticket || 'rest'}
      />
      <Foot>
        Settled{' '}
        <b className="mx-1 font-medium text-ink">{formatCents(todayCents - todayEstimateCents)}</b>{' '}
        + estimate <b className="mx-1 font-medium text-ink">≈ {formatCents(todayEstimateCents)}</b>{' '}
        = {formatCents(todayCents)}, the figure Home shows
      </Foot>
    </>
  );
};
