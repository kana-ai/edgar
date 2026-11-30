import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { HistoryPanel } from '#ui/screens/actions/index';
import { BILLING_HISTORY } from '#ui/screens/fixtures/index';

const runs = Array.from({ length: 20 }, () => BILLING_HISTORY)
  .flat()
  .map((run, i) => ({ ...run, key: `R-${i}`, id: `revision ${60 - i}`, href: `/runs/R-${i}` }));

describe('HistoryPanel', () => {
  test('more runs than a page shows one page and a pager that moves to the next, each run named and linked to its page', () => {
    render(
      <HistoryPanel
        ticket="API-29"
        title="60 runs"
        note="Every run of this ticket, newest first."
        runs={runs}
        onClose={() => undefined}
      />,
    );
    const list = screen.getByRole('list', { name: 'Runs of this ticket' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText('1–10 of 60 runs')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(within(list).getByRole('link', { name: 'revision 50' })).toHaveAttribute(
      'href',
      '/runs/R-10',
    );
  });

  test('a ticket with no run left shows its note and no pager', () => {
    render(
      <HistoryPanel
        ticket="API-29"
        title="0 runs"
        note="No runs of this ticket are left to show."
        runs={[]}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText('No runs of this ticket are left to show.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  });

  test('runs that did not load say so and offer Try again in place of the list', () => {
    let tried = 0;
    render(
      <HistoryPanel
        ticket="API-29"
        title="History"
        note=""
        runs={[]}
        failed={{
          onRetry: () => {
            tried += 1;
          },
        }}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByRole('heading', { name: 'History didn’t load' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Runs of this ticket' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(tried).toBe(1);
  });
});
