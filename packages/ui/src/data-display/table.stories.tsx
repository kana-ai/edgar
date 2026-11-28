import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { RUNS } from './fixtures';
import { formatCents, formatDuration } from './format';
import type { RunListItem } from './run-list';
import { StatusChip } from './status';
import { type Column, Table } from './table';

type RunTableProps = {
  rows: readonly RunListItem[];
  selectedKey?: string | undefined;
  /** Opens a run from anywhere on its row; the title names the row's button. */
  onOpen: (key: string) => void;
};

const COLUMNS: readonly Column<RunListItem>[] = [
  {
    id: 'run',
    header: 'Run',
    width: '84px',
    cell: (run) => <span className="font-mono text-meta text-ink">{run.key}</span>,
  },
  {
    id: 'ticket',
    header: 'Ticket',
    width: '84px',
    cell: (run) => <span className="font-mono text-meta text-muted">{run.ticket}</span>,
  },
  { id: 'title', header: 'Title', primary: true, cell: (run) => run.title },
  { id: 'state', header: 'State', width: '140px', cell: (run) => <StatusChip state={run.state} /> },
  { id: 'who', header: 'Asked by', width: '110px', cell: (run) => run.who },
  {
    id: 'cost',
    header: 'Cost',
    width: '72px',
    align: 'end',
    cell: (run) => formatCents(run.costCents),
  },
  {
    id: 'took',
    header: 'Took',
    width: '72px',
    align: 'end',
    cell: (run) => formatDuration(run.elapsedSeconds),
  },
];

const RunTable = ({ rows, selectedKey, onOpen }: RunTableProps) => (
  <Table
    label="Runs this week"
    columns={COLUMNS}
    rows={rows}
    rowKey={(run) => run.key}
    selectedKey={selectedKey}
    onSelect={onOpen}
  />
);

const meta = {
  title: 'Data display/Table',
  component: RunTable,
  args: { rows: RUNS, onOpen: fn<RunTableProps['onOpen']>() },
  argTypes: {
    rows: { control: false },
    selectedKey: { control: 'select', options: [undefined, ...RUNS.map((run) => run.key)] },
  },
} satisfies Meta<typeof RunTable>;

export default meta;

type Story = StoryObj<typeof meta>;

const rowOf = (canvasElement: HTMLElement, text: string): HTMLElement => {
  const row = within(canvasElement).getByText(text).closest('tr');
  if (row === null) throw new Error(`no row holds ${text}`);
  return row;
};

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('table', { name: 'Runs this week' })).toBeVisible();
    await expect(canvas.getAllByRole('columnheader')).toHaveLength(7);
    await userEvent.click(canvas.getByRole('button', { name: 'Add an audit log export' }));
    await expect(args.onOpen).toHaveBeenCalledWith('R-2492');
  },
};

/** A row opens from any cell by click, and by Enter or Space once focused, with a focus ring. */
export const RowActivation: Story = {
  args: { rows: RUNS.slice(0, 3) },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const [first, second] = canvas.getAllByRole('button');
    if (first === undefined || second === undefined) throw new Error('rows have no buttons');
    const row = first.closest('tr');
    if (row === null) throw new Error('the button is not in a row');
    const cost = within(row).getAllByRole('cell').at(-1);
    if (cost === undefined) throw new Error('no cost cell');
    const box = cost.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    await expect(hit).toBe(first);
    await userEvent.click(first);
    await expect(args.onOpen).toHaveBeenLastCalledWith(RUNS[0]?.key);
    await userEvent.tab();
    await expect(second).toHaveFocus();
    await expect(getComputedStyle(second, '::after').boxShadow).not.toBe('none');
    await userEvent.keyboard('{Enter}');
    await expect(args.onOpen).toHaveBeenLastCalledWith(RUNS[1]?.key);
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    await userEvent.keyboard(' ');
    await expect(args.onOpen).toHaveBeenLastCalledWith(RUNS[0]?.key);
    await expect(args.onOpen).toHaveBeenCalledTimes(3);
  },
};

/** The selected row fills, and the dashed rules on both sides of it give way. */
export const Selected: Story = {
  args: { selectedKey: 'R-2492' },
  play: async ({ canvasElement }) => {
    const selected = rowOf(canvasElement, 'Add an audit log export');
    await expect(selected).toHaveAttribute('aria-current', 'true');
    await expect(selected).not.toHaveAttribute('data-ruled');
    await expect(rowOf(canvasElement, 'Rate limit token refresh')).not.toHaveAttribute(
      'data-ruled',
    );
    await expect(rowOf(canvasElement, 'Paginate the webhooks endpoint')).toHaveAttribute(
      'data-ruled',
    );
  },
};

/** Dashed rules sit between rows only: never above the first. */
export const RuledRows: Story = {
  args: { rows: RUNS.slice(0, 4) },
  play: async ({ canvasElement }) => {
    const rows = within(canvasElement).getAllByRole('row').slice(1);
    await expect(rows).toHaveLength(4);
    await expect(rows.map((row) => row.hasAttribute('data-ruled'))).toEqual([
      false,
      true,
      true,
      true,
    ]);
    /* Every row keeps one cell per column, each starting under its header. */
    const headers = within(canvasElement).getAllByRole('columnheader');
    for (const row of rows) {
      const cells = within(row).getAllByRole('cell');
      await expect(cells).toHaveLength(headers.length);
      for (const [i, cell] of cells.entries()) {
        const header = headers[i];
        if (header === undefined) throw new Error(`no header for column ${String(i)}`);
        await expect(
          Math.abs(cell.getBoundingClientRect().left - header.getBoundingClientRect().left),
        ).toBeLessThan(1);
      }
    }
  },
};

export const SingleRow: Story = {
  args: { rows: RUNS.slice(2, 3) },
};
