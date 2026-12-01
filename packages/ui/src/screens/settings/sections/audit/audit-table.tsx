import { useState } from 'react';
import { Button } from '#ui/button/index';
import { type Column, Table } from '#ui/data-display/index';
import { ArrowDown01Icon, ArrowRight01Icon, Icon } from '#ui/icon/index';
import type { AuditKind, AuditRow } from '#ui/screens/settings/types';

/** How each kind reads on its chip. */
export const KIND_LABEL = {
  setting: 'Setting',
  member: 'Member',
  invitation: 'Invitation',
  key: 'Workspace key',
} as const satisfies Record<AuditKind, string>;

export type AuditTableProps = {
  rows: readonly AuditRow[];
  /** Below about 700px Who and Kind hide, and the open row still names who. */
  narrow: boolean;
};

/**
 * What an open row shows: what changed, then each labelled line, such as before, after and from.
 * @param props The row.
 * @returns The well.
 */
const Detail = ({ row }: { row: AuditRow }) => (
  <div className="mb-2.5 rounded-lg bg-well px-3 py-2.5 font-mono text-meta leading-[18px] text-ink">
    <div className="truncate">{row.detail.key}</div>
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
      {row.detail.lines.map(([label, text]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="m-0 truncate">{text}</dd>
        </div>
      ))}
    </dl>
  </div>
);

/**
 * The audit log's changes, newest first: when, who, the change in a sentence with a muted line under it, and its kind; a row opens to show before, after and from.
 * @param props The rows and the layout.
 * @returns The table.
 */
export const AuditTable = ({ rows, narrow }: AuditTableProps) => {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    setOpen((shown) => {
      const next = new Set(shown);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const columns: Column<AuditRow>[] = [
    {
      id: 'when',
      header: 'When',
      width: narrow ? '116px' : '132px',
      cell: (row) => <span className="text-meta text-muted">{row.when}</span>,
    },
    ...(narrow
      ? []
      : [
          {
            id: 'who',
            header: 'Who',
            width: '150px',
            cell: (row: AuditRow) => <span className="truncate text-ink">{row.who}</span>,
          },
        ]),
    {
      id: 'change',
      header: 'Change',
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-ink">{row.change}</span>
          {row.line === undefined ? null : (
            <span className="truncate font-mono text-meta text-muted">{row.line}</span>
          )}
        </span>
      ),
    },
    ...(narrow
      ? []
      : [
          {
            id: 'kind',
            header: 'Kind',
            width: '120px',
            cell: (row: AuditRow) =>
              row.kind === undefined ? null : (
                <span className="inline-flex h-5 items-center rounded-chip bg-wash px-1.5 text-meta font-medium text-text">
                  {KIND_LABEL[row.kind]}
                </span>
              ),
          },
        ]),
    {
      id: 'more',
      header: <span className="sr-only">Details</span>,
      width: '44px',
      align: 'end',
      cell: (row) => {
        const shown = open.has(row.id);
        return (
          <Button
            variant="quiet"
            aria-expanded={shown}
            iconOnly={{ label: shown ? 'Hide details' : 'Show details' }}
            startIcon={
              <Icon icon={shown ? ArrowDown01Icon : ArrowRight01Icon} className="text-muted" />
            }
            onClick={() => {
              toggle(row.id);
            }}
          />
        );
      },
    },
  ];
  return (
    <Table
      label="Changes"
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      detail={{ of: (row) => <Detail row={row} />, open }}
      className="[&_tbody_tr]:h-13"
    />
  );
};
