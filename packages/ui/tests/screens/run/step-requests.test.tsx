import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { STEP_REQUESTS } from '#ui/screens/fixtures/index';
import { formatMicroUsd, StepRequests } from '#ui/screens/run/step-requests';

describe('StepRequests', () => {
  test('lists each request with who paid, marks a cut-short one, and totals them', () => {
    render(<StepRequests requests={STEP_REQUESTS} />);
    const table = screen.getByRole('table', { name: 'Model requests' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(5);
    expect(rows[1]).toHaveTextContent('Workspace');
    expect(rows[2]).toHaveTextContent('Own key');
    expect(rows[3]).toHaveTextContent('Shared · grace');
    expect(rows[1]).toHaveTextContent('09:41 · 14.4K cache');
    expect(rows[3]).toHaveTextContent(/09:44(?! ·)/);
    expect(rows[3]).toHaveTextContent('incomplete');
    expect(within(table).getAllByText('incomplete')).toHaveLength(1);
    expect(rows[4]).toHaveTextContent('Total3 requests41.2K in3.2K out$0.1211');
  });

  test('shows the full token counts and the paying member on hover', () => {
    render(<StepRequests requests={STEP_REQUESTS} />);
    expect(screen.getByTitle('Shared, grace@example.com')).toBeInTheDocument();
    expect(screen.getByTitle('900 in, 330 out, 0 cache read, 0 cache written')).toBeInTheDocument();
  });

  test('a step with no request shows the empty state with its figure', () => {
    render(<StepRequests requests={[]} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('heading', { name: 'No model requests' })).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'A sieve with nothing caught in it' }),
    ).toBeInTheDocument();
  });

  test('more requests than a page shows one page and a pager, totals them all, and Next page moves on', () => {
    render(<StepRequests requests={Array.from({ length: 20 }, () => STEP_REQUESTS).flat()} />);
    const table = screen.getByRole('table', { name: 'Model requests' });
    expect(within(table).getAllByRole('row')).toHaveLength(12);
    expect(within(table).getByText('60 requests')).toBeInTheDocument();
    expect(screen.getByText('1–10 of 60 requests')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(within(table).getAllByRole('row')).toHaveLength(12);
    expect(screen.getByText('11–20 of 60 requests')).toBeInTheDocument();
  });

  test('costs read down to a hundredth of a cent', () => {
    expect([formatMicroUsd(0), formatMicroUsd(12_300), formatMicroUsd(2_500_000)]).toEqual([
      '$0.00',
      '$0.0123',
      '$2.50',
    ]);
  });
});
