import { type ReactNode, useEffect, useState } from 'react';
import { Kbd } from '#ui/button/index';
import { type Column, Table } from '#ui/data-display/index';
import { ArrowDown01Icon, ArrowUp01Icon, Icon } from '#ui/icon/index';
import { Pagination } from '#ui/navigation/index';
import { Cell } from '#ui/screens/document/cell';
import { resolveHref, withParams } from '#ui/screens/document/links';
import type { ScreenCell, ScreenContext, ScreenRow, ScreenTable } from '#ui/screens/document/types';
import { useFit } from '#ui/screens/frame/index';
import { StateBlock } from './state';

type Row = { readonly key: string; readonly row: ScreenRow };

/** A link inside a row's button would nest one control in another, so there it reads as text. */
const plainOf = (cell: ScreenCell): ScreenCell =>
  cell.kind === 'link' ? { kind: 'text', text: cell.text } : cell;

const Cells = ({ cells, context }: { cells: readonly ScreenCell[]; context: ScreenContext }) =>
  cells.map((cell, index) => (
    <span key={index} className="inline-flex max-w-full min-w-0 items-center">
      {index > 0 ? <span className="px-1 text-faint">·</span> : null}
      <Cell cell={cell} context={context} />
    </span>
  ));

/**
 * The button at a row's end that shows or hides its footer line.
 * @param props Whether the line shows, the row's name and what a press does.
 * @returns The button.
 */
const FooterToggle = ({
  open,
  name,
  onToggle,
}: {
  open: boolean;
  name: string;
  onToggle: () => void;
}) => (
  <button
    type="button"
    aria-expanded={open}
    aria-label={`${open ? 'Hide' : 'Show'} more about ${name}`}
    onClick={onToggle}
    className="relative z-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-muted outline-none hover-fine:hover:bg-wash hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
  >
    <Icon icon={open ? ArrowUp01Icon : ArrowDown01Icon} size={14} />
  </button>
);

/**
 * The Open shortcut at the end of a row's line, as on Runs: Enter on the row's title does the same.
 * @param props What a press does.
 * @returns The button.
 */
const OpenShortcut = ({ onOpen }: { onOpen: () => void }) => (
  <button
    type="button"
    aria-keyshortcuts="Enter"
    onClick={onOpen}
    className="inline-flex cursor-pointer items-center gap-1.5 rounded-chip border-0 bg-transparent p-0 text-meta text-muted outline-none hover-fine:hover:text-ink focus-visible:ring-2 focus-visible:ring-focus"
  >
    {/* The key cap is named by aria-keyshortcuts, so the button's name is the label alone. */}
    <span aria-hidden="true" className="contents">
      <Kbd>↵</Kbd>
    </span>
    Open
  </button>
);

const nameOf = (row: ScreenRow): string => {
  const first = row.cells[0];
  if (first === undefined) return 'this row';
  return first.kind === 'time' ? first.at : first.text;
};

/**
 * The table's columns at a desktop width: the document's own, the row's button in the first column without links, and the footer's toggle at the end when a row has a footer.
 * @param table The table.
 * @param context The page's context.
 * @param footer The rows whose footer shows, and what a toggle does.
 * @returns The columns.
 */
const wideColumns = (
  table: ScreenTable,
  context: ScreenContext,
  footer: { open: ReadonlySet<string>; toggle: (key: string) => void },
): readonly Column<Row>[] => {
  const linked = table.rows.some((row) => row.href !== undefined);
  const footed = table.rows.some((row) => row.footer !== undefined);
  const primary = table.columns.findIndex((_, index) =>
    table.rows.every((row) => row.cells[index]?.kind !== 'link'),
  );
  const columns = table.columns.map((column, index): Column<Row> => ({
    id: String(index),
    header: column.label,
    width: column.width === undefined ? undefined : `${column.width}px`,
    align: column.align,
    primary: (linked || footed) && index === primary,
    cell: ({ row }) => {
      const cell = row.cells[index];
      return cell === undefined ? null : <Cell cell={cell} context={context} />;
    },
  }));
  if (!table.rows.some((row) => row.footer !== undefined)) return columns;
  const toggle: Column<Row> = {
    id: 'footer',
    header: <span className="sr-only">More</span>,
    width: '40px',
    align: 'end',
    cell: ({ key, row }) =>
      row.footer === undefined ? null : (
        <FooterToggle
          open={footer.open.has(key)}
          name={nameOf(row)}
          onToggle={() => {
            footer.toggle(key);
          }}
        />
      ),
  };
  return [...columns, toggle];
};

/**
 * One row on a phone, in three lines: the first cell, the main column's cell in ink, then the rest muted.
 * @param props The row, the document's columns and the page's context.
 * @returns The lines.
 */
const PhoneLines = ({
  row,
  table,
  context,
}: {
  row: ScreenRow;
  table: ScreenTable;
  context: ScreenContext;
}) => {
  const main = table.columns.findIndex((column) => column.width === undefined);
  const cells = row.href === undefined ? row.cells : row.cells.map(plainOf);
  const rest = cells.filter((cell, index) => index > 0 && index !== main && cell.kind !== 'status');
  const second = main > 0 ? cells[main] : undefined;
  const first = cells[0];
  return (
    <span className="flex min-w-0 flex-col py-2">
      {first === undefined ? null : <Cell cell={first} context={context} />}
      {second === undefined ? null : <Cell cell={second} context={context} />}
      {rest.length === 0 ? null : (
        <span className="flex min-w-0 text-meta text-muted">
          <Cells cells={rest} context={context} />
        </span>
      )}
    </span>
  );
};

const phoneColumns = (table: ScreenTable, context: ScreenContext): readonly Column<Row>[] => {
  const main: Column<Row> = {
    id: 'main',
    header: table.columns[0]?.label,
    primary: true,
    cell: ({ row }) => <PhoneLines row={row} table={table} context={context} />,
  };
  const statuses = table.rows.some((row) => row.cells.some((cell) => cell.kind === 'status'));
  if (!statuses) return [main];
  return [
    main,
    {
      id: 'status',
      header: <span className="sr-only">Status</span>,
      width: '104px',
      align: 'end',
      cell: ({ row }) => (
        <Cells cells={row.cells.filter((cell) => cell.kind === 'status')} context={context} />
      ),
    },
  ];
};

/**
 * Keeps which rows show their footer line.
 * @returns The open rows and a toggle.
 */
const useOpen = () => {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => {
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  return { open, toggle };
};

/**
 * A table's pager: a page links to `page` in the query, a size to `size` from the first page.
 * @param props The pager and the page's context.
 * @returns The pager.
 */
const TablePager = ({
  pager,
  context,
}: {
  pager: NonNullable<ScreenTable['pager']>;
  context: ScreenContext;
}) => (
  <Pagination
    page={pager.page}
    size={pager.size}
    total={pager.total}
    noun={pager.noun ?? ''}
    className="ps-2.5 pe-0"
    onPageChange={(page) => {
      context.onNavigate(withParams(context.query, [['page', String(page)]]));
    }}
    onSizeChange={(size) => {
      context.onNavigate(
        withParams(context.query, [
          ['size', String(size)],
          ['page', ''],
        ]),
      );
    }}
  />
);

/**
 * A table of the house: rows of one height, a row's footer line folded under it, its pager last, and its empty state in a section's size. Wide, a click on a row with a line opens the line, which ends in Open when the row has a page; Enter on the row's title opens the page. On a phone each row reads as lines and a click opens the page.
 * @param props The table and the page's context.
 * @returns The table, its pager, or its empty state.
 */
export const TableBlock = ({ table, context }: { table: ScreenTable; context: ScreenContext }) => {
  const [box, fit] = useFit();
  const footer = useOpen();
  const rows = table.rows.map((row, index): Row => ({ key: String(index), row }));
  const linked = table.rows.some((row) => row.href !== undefined);
  const footed = fit !== 'phone' && table.rows.some((row) => row.footer !== undefined);
  const opens = (key: string) => {
    const href = table.rows[Number(key)]?.href;
    if (href !== undefined) context.onNavigate(resolveHref(href, context.query));
  };
  // A click on a row with a line opens the line, as on Runs; Enter on the row's title opens its page.
  useEffect(() => {
    const element = box.current;
    if (element === null || !footed) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey)
        return;
      if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-row-target'))
        return;
      const key = event.target.closest<HTMLElement>('tr')?.dataset['row'];
      if (key === undefined || table.rows[Number(key)]?.href === undefined) return;
      event.preventDefault();
      opens(key);
    };
    element.addEventListener('keydown', onKey);
    return () => {
      element.removeEventListener('keydown', onKey);
    };
  });
  let body: ReactNode = <StateBlock state={table.empty} size="section" context={context} />;
  if (rows.length > 0) {
    body = (
      <Table
        label={table.columns.map((column) => column.label).join(', ')}
        columns={
          fit === 'phone' ? phoneColumns(table, context) : wideColumns(table, context, footer)
        }
        rows={rows}
        rowKey={({ key }) => key}
        onSelect={
          linked || footed
            ? (key) => {
                if (footed && table.rows[Number(key)]?.footer !== undefined) footer.toggle(key);
                else opens(key);
              }
            : undefined
        }
        detail={{
          of: ({ key, row }) => (
            <span className="flex h-8 min-w-0 items-center gap-4 text-ink">
              {(row.footer ?? []).map((cell, index) => (
                <Cell key={index} cell={cell} context={context} />
              ))}
              {row.href === undefined ? null : (
                <>
                  <span className="flex-1" />
                  <OpenShortcut
                    onOpen={() => {
                      opens(key);
                    }}
                  />
                </>
              )}
            </span>
          ),
          open: fit === 'phone' ? new Set() : footer.open,
        }}
      />
    );
  }
  return (
    <div ref={box} className="flex min-w-0 flex-col">
      {body}
      {table.pager === undefined || rows.length === 0 ? null : (
        <TablePager pager={table.pager} context={context} />
      )}
    </div>
  );
};
