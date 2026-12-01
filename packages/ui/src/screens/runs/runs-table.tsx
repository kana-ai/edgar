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
import { Pagination } from '#ui/navigation/index';
import type { Fit } from '#ui/screens/frame/index';
import { FooterToggle, type RunActions, RunFooter, useRunShortcuts } from './run-footer';

/** One run in the Runs table. */
export type RunRow = {
  readonly id: string;
  /** The version the page read, so Stop and Retry from the list are refused when the run moved on. */
  readonly version: number;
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
  /** The git branch the run works on, once it made one. */
  readonly branch?: string | undefined;
  /** What a waiting run waits on: an answer to its question, or an approval. */
  readonly needs?: 'question' | 'approval' | undefined;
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

export type RunsTableProps = {
  rows: readonly RunRow[];
  /** Started by gives way in a narrow window; a phone keeps the title, status and cost. */
  fit: Fit;
  /** Whether the Est. cost column shows: only to a person who may see costs. */
  costs: boolean;
  /** Opens a run from a click on its row on a phone, which has no line under a run; wider, the click opens the line. */
  onOpen: (id: string) => void;
  page: RunsPage;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  /** What the shortcuts under each run do. */
  actions: RunActions;
};

/**
 * The page of runs, newest first, with the pager under it; a click on a run opens its line of links and shortcuts.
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
  actions,
}: RunsTableProps) => {
  const { area, dialog, run } = useRunShortcuts(rows, actions);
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
    header: <span className="sr-only">Links and shortcuts</span>,
    width: '40px',
    align: 'end',
    cell: (r) => <FooterToggle run={r} open={open.has(r.id)} onToggle={toggle} />,
  };
  const shown =
    fit === 'phone' ? phoneColumns(costs) : [...columns(fit === 'narrow', costs), footer];
  // The line starts under the title: the widths before it, plus the title cell's 6px start padding, less the line's own 10px.
  const indent = `${
    shown
      .slice(
        0,
        shown.findIndex((column) => column.id === 'title'),
      )
      .reduce((sum, column) => sum + Number.parseInt(column.width ?? '0', 10), 0) - 4
  }px`;
  return (
    <>
      {/* Keys pressed on a row's buttons or links reach here; the row and its line carry the run's id. */}
      <div ref={area} className="min-h-0 flex-1 overflow-y-auto px-2">
        <Table
          label="Runs"
          columns={shown}
          rows={rows}
          rowKey={(r) => r.id}
          onSelect={fit === 'phone' ? onOpen : toggle}
          stickyHeader
          detail={
            fit === 'phone'
              ? undefined
              : {
                  of: (r) => (
                    <RunFooter run={r} canAct={actions.canAct} indent={indent} onShortcut={run} />
                  ),
                  open,
                }
          }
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
      {dialog}
    </>
  );
};
