import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { type Column, Table } from '#ui/data-display/index';

type Run = { id: string; title: string; cost: string };

const ROWS: readonly Run[] = [
  { id: 'R-1', title: 'Fix the flaky checkout test', cost: '$1.92' },
  { id: 'R-2', title: 'Add an audit log export', cost: '$4.05' },
  { id: 'R-3', title: 'Load images lazily', cost: '$0.22' },
  { id: 'R-4', title: 'Rate limit the public API', cost: '$5.60' },
];

const COLUMNS: readonly Column<Run>[] = [
  { id: 'title', header: 'Title', cell: (r) => r.title },
  { id: 'cost', header: 'Cost', cell: (r) => r.cost, width: '64px', align: 'end' },
];

const bodyRows = (): HTMLElement[] => screen.getAllByRole('row').slice(1);

const bodyRow = (index: number): HTMLElement => {
  const row = bodyRows()[index];
  if (row === undefined) throw new Error(`no body row ${index}`);
  return row;
};

describe('Table', () => {
  test('draws dashed rules between rows only, never above the first', () => {
    render(<Table label="Runs" columns={COLUMNS} rows={ROWS} rowKey={(r) => r.id} />);
    expect(bodyRows().map((row) => row.hasAttribute('data-ruled'))).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  test('marks the selected row and drops the rules on both its edges', () => {
    render(
      <Table label="Runs" columns={COLUMNS} rows={ROWS} rowKey={(r) => r.id} selectedKey="R-2" />,
    );
    const rows = bodyRows();
    expect(rows[1]).toHaveAttribute('aria-current', 'true');
    expect(rows[0]).not.toHaveAttribute('aria-current');
    expect(rows.map((row) => row.hasAttribute('data-ruled'))).toEqual([false, false, false, true]);
  });

  test('renders headers and cells through the column definitions', () => {
    render(<Table label="Runs" columns={COLUMNS} rows={ROWS} rowKey={(r) => r.id} />);
    expect(screen.getByRole('columnheader', { name: 'Cost' })).toHaveStyle({ width: '64px' });
    expect(within(bodyRow(1)).getByText('$4.05')).toHaveClass('text-end');
  });

  test('without onSelect a row holds no button', () => {
    render(<Table label="Runs" columns={COLUMNS} rows={ROWS} rowKey={(r) => r.id} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  test('with onSelect each row opens through a button in its primary cell', () => {
    const picked: string[] = [];
    const columns: readonly Column<Run>[] = [
      { id: 'cost', header: 'Cost', cell: (r) => r.cost },
      { id: 'title', header: 'Title', primary: true, cell: (r) => r.title },
    ];
    render(
      <Table
        label="Runs"
        columns={columns}
        rows={ROWS}
        rowKey={(r) => r.id}
        onSelect={(key) => {
          picked.push(key);
        }}
      />,
    );
    expect(screen.getAllByRole('button')).toHaveLength(4);
    fireEvent.click(within(bodyRow(2)).getByRole('button', { name: 'Load images lazily' }));
    expect(picked).toEqual(['R-3']);
  });

  test('without a primary column the first column names the row', () => {
    render(
      <Table
        label="Runs"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(r) => r.id}
        onSelect={() => undefined}
      />,
    );
    expect(within(bodyRow(0)).getByRole('button')).toHaveTextContent('Fix the flaky checkout test');
  });
});
