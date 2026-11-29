import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { USAGE, USAGE_TOP_RUNS } from '#ui/screens/fixtures/index';
import { RunsCostTable } from '#ui/screens/usage/tables/runs-table';

const note = '≈ still running, settles when the stage ends';

/**
 * Renders the runs table of a page of runs.
 * @param rows The runs on the page.
 */
function renderRuns(rows: typeof USAGE_TOP_RUNS) {
  render(
    <RunsCostTable
      view={{ kind: 'top', rows, page: { index: 1, size: 20, total: rows.length } }}
      narrow={false}
      todayCents={USAGE.budget.todayCents}
      todayEstimateCents={0}
      onOpenRun={() => undefined}
      onRunsPage={() => undefined}
    />,
  );
}

describe('RunsCostTable', () => {
  test('explains the estimate mark when a run on the page is still running', () => {
    renderRuns(USAGE_TOP_RUNS);
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  test('says nothing of estimates when every run on the page is settled', () => {
    renderRuns(USAGE_TOP_RUNS.filter((run) => !run.estimate));
    expect(screen.queryByText(note)).toBeNull();
  });
});
