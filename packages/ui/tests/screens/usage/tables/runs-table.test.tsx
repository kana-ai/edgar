import { describe, expect, test } from 'bun:test';
import { render, screen, within } from '@testing-library/react';
import { USAGE, USAGE_TOP_RUNS } from '#ui/screens/fixtures/index';
import type { Fit } from '#ui/screens/frame/index';
import { RunsCostTable } from '#ui/screens/usage/tables/runs-table';

const note = '≈ still running, settles when the stage ends';

/**
 * Renders the runs table of a page of runs.
 * @param rows The runs on the page.
 * @param fit How much room the table has.
 */
function renderRuns(rows: typeof USAGE_TOP_RUNS, fit: Fit = 'wide') {
  render(
    <RunsCostTable
      view={{ kind: 'top', rows, page: { index: 1, size: 20, total: rows.length } }}
      fit={fit}
      todayCents={USAGE.budget.todayCents}
      todayEstimateCents={0}
      onOpenRun={() => undefined}
      onRunsPage={() => undefined}
    />,
  );
}

describe('RunsCostTable', () => {
  test('on a phone keeps the title, status and cost of each run', () => {
    renderRuns(USAGE_TOP_RUNS, 'phone');
    const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
    expect(headers).toEqual(['Title', 'Status', 'Cost']);
  });

  test('explains the estimate mark when a run on the page is still running', () => {
    renderRuns(USAGE_TOP_RUNS);
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  test('says nothing of estimates when every run on the page is settled', () => {
    renderRuns(USAGE_TOP_RUNS.filter((run) => !run.estimate));
    expect(screen.queryByText(note)).toBeNull();
  });

  test('shows the card, project, start time and what the run came to, with a revision noted after its title', () => {
    renderRuns(USAGE_TOP_RUNS);
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Card',
      'Title',
      'Project',
      'Started',
      'Status',
      'Tokens in / out',
      'Cost',
    ]);
    const revision = screen.getByRole('row', { name: /PLAT-409/ });
    expect(within(revision).getByText('revision 2')).toBeInTheDocument();
    expect(screen.getByText('Ready for review')).toBeInTheDocument();
  });
});
