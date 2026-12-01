import { Fragment, type ReactNode } from 'react';
import { cn } from '#ui/styling/index';
import { ruledAt } from './rules';

export type Column<Row> = {
  id: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  /** A CSS width, e.g. "72px"; columns without one share the rest. */
  width?: string | undefined;
  align?: 'start' | 'end' | undefined;
  /** With `onSelect`, this column's cell becomes the row's button and names it; else the first. */
  primary?: boolean | undefined;
};

export type TableProps<Row> = {
  /** Names the table for screen readers. */
  label: string;
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  selectedKey?: string | undefined;
  /** Makes each row open by click, Enter or Space, through a button in its primary cell. */
  onSelect?: ((key: string) => void) | undefined;
  /** A line under each row whose key is open; the row and its line share one wash fill, with a gap after them in place of the dashed rule. */
  detail?: { readonly of: (row: Row) => ReactNode; readonly open: ReadonlySet<string> } | undefined;
  /** Keeps the header row in view while the rows scroll under it, for a table inside its own scroll area. */
  stickyHeader?: boolean | undefined;
  className?: string | undefined;
};

const ALIGN = { start: 'text-start', end: 'text-end' } as const satisfies Record<
  'start' | 'end',
  string
>;

/** Stretched over the whole row, so the row is the click target and wears the focus ring. */
/**
 * A pseudo-element on a <tr> becomes an extra cell in Chrome and shifts the row, so the dashed
 * rule is a 1px background on each cell, inset 10px at the row's two ends.
 */
export const CELL_RULE =
  'bg-[repeating-linear-gradient(to_right,var(--color-rule)_0_3px,transparent_3px_6px)] bg-[length:100%_1px] bg-top bg-no-repeat first:bg-[length:calc(100%-10px)_1px] first:bg-right-top last:bg-[length:calc(100%-10px)_1px] last:bg-left-top';

export const ROW_TARGET =
  'block w-full cursor-pointer truncate border-0 bg-transparent p-0 text-start outline-none after:absolute after:inset-0 after:rounded-control focus-visible:after:ring-2 focus-visible:after:ring-focus focus-visible:after:ring-inset';

/** A boxless list table: dashed rules between rows, hover and selected fills, tabular numbers. */
export const Table = <Row,>({
  label,
  columns,
  rows,
  rowKey,
  selectedKey,
  onSelect,
  detail,
  stickyHeader = false,
  className,
}: TableProps<Row>) => {
  const selectedIndex = rows.findIndex((row) => rowKey(row) === selectedKey);
  const primaryId = (columns.find((col) => col.primary === true) ?? columns[0])?.id;
  const cellPad = 'px-1.5 first:ps-2.5 last:pe-2.5';
  return (
    <table
      aria-label={label}
      className={cn(
        'w-full table-fixed border-collapse text-body text-ink tabular-nums',
        className,
      )}
    >
      <thead>
        <tr className="h-7">
          {columns.map((col) => (
            <th
              key={col.id}
              scope="col"
              style={col.width === undefined ? undefined : { width: col.width }}
              className={cn(
                'text-label font-medium tracking-[0.5px] text-muted uppercase',
                cellPad,
                ALIGN[col.align ?? 'start'],
                stickyHeader && 'sticky top-0 z-10 bg-panel',
              )}
            >
              {col.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => {
          const key = rowKey(row);
          const selected = i === selectedIndex;
          const open = detail?.open.has(key) === true;
          const previous = rows[i - 1];
          const afterOpen = previous !== undefined && detail?.open.has(rowKey(previous)) === true;
          const ruled = ruledAt(i, selectedIndex) && !afterOpen;
          return (
            <Fragment key={key}>
              <tr
                data-row={key}
                aria-current={selected || undefined}
                data-ruled={ruled || undefined}
                className={cn(
                  'relative h-8.5',
                  selected ? '*:bg-selected' : open ? '*:bg-wash' : 'hover-fine:hover:*:bg-hover',
                )}
              >
                {columns.map((col) => (
                  <td
                    key={col.id}
                    className={cn(
                      'truncate',
                      open
                        ? 'first:rounded-ss-control last:rounded-se-control'
                        : 'first:rounded-s-control last:rounded-e-control',
                      ruled && CELL_RULE,
                      cellPad,
                      ALIGN[col.align ?? 'start'],
                    )}
                  >
                    {onSelect !== undefined && col.id === primaryId ? (
                      <button
                        type="button"
                        data-row-target
                        onClick={() => {
                          onSelect(key);
                        }}
                        className={ROW_TARGET}
                      >
                        {col.cell(row)}
                      </button>
                    ) : (
                      col.cell(row)
                    )}
                  </td>
                ))}
              </tr>
              {open && detail !== undefined ? (
                <tr data-row={key}>
                  {/* The fill sits on a box inside the cell, so the cell's bottom padding is a gap before the next row. */}
                  <td
                    colSpan={columns.length}
                    className={cn('p-0', i < rows.length - 1 && 'pb-1.5')}
                  >
                    <div className="flex min-h-8 flex-col justify-center rounded-b-control bg-wash ps-2.5 pe-2.5 text-meta text-muted">
                      {detail.of(row)}
                    </div>
                  </td>
                </tr>
              ) : null}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
};
