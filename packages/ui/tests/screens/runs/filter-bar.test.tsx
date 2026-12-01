import { describe, expect, test } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { RUNS_CHOICES } from '#ui/screens/fixtures/index';
import { FilterBar, type FilterKey } from '#ui/screens/runs/filter-bar';

const nothing = () => undefined;

describe('FilterBar', () => {
  test('a filter that is off is a pill with its name; a set one shows its value and clears from its cross', () => {
    const cleared: FilterKey[] = [];
    render(
      <FilterBar
        filters={{ when: 'Last 7 days' }}
        choices={RUNS_CHOICES}
        onFilter={nothing}
        onClear={(key) => {
          cleared.push(key);
        }}
        onClearAll={nothing}
        summary="3 runs"
      />,
    );
    expect(screen.getByRole('button', { name: 'Project' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /When.*Last 7 days/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the when filter' }));
    expect(cleared).toEqual(['when']);
  });

  test('Clear filters shows only once a filter is set, and clears them all', () => {
    let clearedAll = 0;
    const { rerender } = render(
      <FilterBar
        filters={{}}
        choices={RUNS_CHOICES}
        onFilter={nothing}
        onClear={nothing}
        onClearAll={nothing}
        summary="3 runs"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    rerender(
      <FilterBar
        filters={{ project: 'payments' }}
        choices={RUNS_CHOICES}
        onFilter={nothing}
        onClear={nothing}
        onClearAll={() => {
          clearedAll += 1;
        }}
        summary="3 runs"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(clearedAll).toBe(1);
  });

  test('a filter with nothing to pick and no value is left out of the row', () => {
    render(
      <FilterBar
        filters={{}}
        choices={{ ...RUNS_CHOICES, ticketOwner: [] }}
        onFilter={nothing}
        onClear={nothing}
        onClearAll={nothing}
        summary="3 runs"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Ticket owner' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Repository' })).toBeInTheDocument();
  });

  test('a filter with nothing to pick but a note says so, and Apply stays off until a value is picked', async () => {
    render(
      <FilterBar
        filters={{}}
        choices={{ ...RUNS_CHOICES, repository: [] }}
        notes={{ repository: 'Repositories didn’t load.' }}
        onFilter={nothing}
        onClear={nothing}
        onClearAll={nothing}
        summary="3 runs"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Repository' }));
    await act(async () => undefined);
    expect(screen.getByRole('dialog', { name: 'Filter by repository' })).toBeInTheDocument();
    expect(screen.getByText('Nothing to pick yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
  });
});
