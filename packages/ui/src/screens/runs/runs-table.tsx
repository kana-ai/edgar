import { useState } from 'react';
import {
  type Column,
  formatCents,
  formatDuration,
  type ShownState,
  StatusChip,
  Table,
  Ticket,
} from '#ui/data-display/index';
import { ArrowDown01Icon, ArrowUp01Icon, GitPullRequestIcon, Icon, UserIcon } from '#ui/icon/index';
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
  /** Who owns the run's card in its tracker: the assignee, or its author when nobody is assigned. */
  readonly ticketOwner?:
    | { readonly name: string; readonly role: 'assignee' | 'creator' }
    | undefined;
  /** The pull request the run opened. */
  readonly pullUrl?: string | undefined;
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

/** The estimated cost at API list prices, shown only to a person who may see costs. */
const costColumns = (costs: boolean, width: string): readonly Column<RunRow>[] =>
  costs
    ? [
        {
          id: 'cost',
          header: <span className="whitespace-nowrap">Est. cost</span>,
          width,
          align: 'end',
          cell: (r) => (r.costCents === undefined ? DASH : formatCents(r.costCents)),
        },
      ]
    : [];

const phoneColumns = (costs: boolean): readonly Column<RunRow>[] => [
  { id: 'title', header: 'Title', primary: true, cell: (r) => r.title },
  {
    id: 'status',
    header: 'Status',
    width: '112px',
    cell: (r) => <StatusChip size="sm" state={r.status.state} label={r.status.label} />,
  },
  ...costColumns(costs, '64px'),
];

const columns = (narrow: boolean, costs: boolean): readonly Column<RunRow>[] => [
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
  ...costColumns(costs, '76px'),
];

/** Whether a run has anything to show under its row: its ticket's link, its owner or its pull request. */
const hasFooter = (r: RunRow) =>
  r.ticket.href !== undefined || r.ticketOwner !== undefined || r.pullUrl !== undefined;

const LINK =
  'inline-flex items-center gap-1.5 text-muted no-underline hover-fine:hover:text-ink focus-visible:rounded-chip focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

/**
 * The line under an open run: its ticket, who owns the ticket and the pull request it opened.
 * @param props The run.
 * @returns The footer's links.
 */
const RunFooter = ({ run }: { run: RunRow }) => (
  <span className="flex h-8 items-center gap-4">
    {run.ticket.href === undefined ? null : <Ticket id={run.ticket.label} href={run.ticket.href} />}
    {run.ticketOwner === undefined ? null : (
      <span className="inline-flex items-center gap-1.5">
        <Icon icon={UserIcon} size={14} />
        {`${run.ticketOwner.role === 'assignee' ? 'Assigned to' : 'Created by'} ${run.ticketOwner.name}`}
      </span>
    )}
    {run.pullUrl === undefined ? null : (
      <a href={run.pullUrl} target="_blank" rel="noreferrer" className={LINK}>
        <Icon icon={GitPullRequestIcon} size={14} />
        Pull request
      </a>
    )}
  </span>
);

/**
 * The button at a row's end that shows or hides its footer; a run with nothing to show has none.
 * @param props The run, whether its footer shows and what a press does.
 * @returns The button, or nothing.
 */
const FooterToggle = ({
  run,
  open,
  onToggle,
}: {
  run: RunRow;
  open: boolean;
  onToggle: (id: string) => void;
}) =>
  hasFooter(run) ? (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} the ticket and links of ${run.title}`}
      onClick={() => {
        onToggle(run.id);
      }}
      className="relative z-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-muted outline-none hover-fine:hover:bg-wash hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
    >
      <Icon icon={open ? ArrowUp01Icon : ArrowDown01Icon} size={14} />
    </button>
  ) : null;

export type RunsTableProps = {
  rows: readonly RunRow[];
  /** Started by gives way in a narrow window; a phone keeps the title, status and cost. */
  fit: Fit;
  /** Whether the Est. cost column shows: only to a person who may see costs. */
  costs: boolean;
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
  costs,
  onOpen,
  page,
  onPageChange,
  onPageSizeChange,
}: RunsTableProps) => {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const footer: Column<RunRow> = {
    id: 'footer',
    header: <span className="sr-only">Ticket and links</span>,
    width: '36px',
    align: 'end',
    cell: (r) => <FooterToggle run={r} open={open.has(r.id)} onToggle={toggle} />,
  };
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        <Table
          label="Runs"
          columns={
            fit === 'phone' ? phoneColumns(costs) : [...columns(fit === 'narrow', costs), footer]
          }
          rows={rows}
          rowKey={(r) => r.id}
          onSelect={onOpen}
          detail={fit === 'phone' ? undefined : { of: (r) => <RunFooter run={r} />, open }}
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
};
