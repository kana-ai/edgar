import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PLAN_STEP, ROUND_1, STEP_REQUESTS } from '#ui/screens/fixtures/index';
import { StepPanel } from '#ui/screens/run/step-panel';
import type { StepDetail } from '#ui/screens/run/types';

/**
 * Renders the open panel for one step.
 * @param step The step to show.
 */
function show(step: StepDetail): void {
  render(
    <StepPanel
      open
      step={step}
      onClose={() => undefined}
      onCopy={() => undefined}
      onAction={() => undefined}
    />,
  );
}

const MANY = Array.from({ length: 20 }, () => STEP_REQUESTS).flat();

describe('StepPanel tabs', () => {
  test('a step with blocks and requests shows Summary and Requests, Summary open first', () => {
    show({ ...PLAN_STEP, requests: STEP_REQUESTS });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Summary',
      'Requests3',
    ]);
    expect(screen.getByRole('tab', { name: 'Summary' })).toHaveAttribute('aria-selected', 'true');
    const shown = within(screen.getByRole('tabpanel'));
    expect(shown.getByText('Ran on')).toBeInTheDocument();
    expect(shown.queryByRole('table')).toBeNull();
  });

  test('picking Requests shows the requests with their total and pager', async () => {
    show({ ...PLAN_STEP, requests: MANY });
    fireEvent.click(screen.getByRole('tab', { name: 'Requests 60' }));
    await waitFor(() => {
      expect(screen.getByRole('table', { name: 'Model requests' })).toBeInTheDocument();
    });
    expect(screen.getByText('1–10 of 60 requests')).toBeInTheDocument();
    expect(screen.queryByText('Ran on')).toBeNull();
  });

  test('a step with no request yet keeps the tab, uncounted, with its empty state', async () => {
    show({ ...PLAN_STEP, requests: [] });
    fireEvent.click(screen.getByRole('tab', { name: 'Requests' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'No model requests' })).toBeInTheDocument();
    });
  });

  test('a step whose requests are not loaded shows its summary with no tabs', () => {
    show(ROUND_1);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('Notes')).toBeInTheDocument();
  });
});

describe('StepPanel Show more', () => {
  test('a long plan opens clamped, and Show more opens it whole and turns into Show less', () => {
    show(PLAN_STEP);
    const plan = screen.getByText(/Add an export button/);
    const more = screen.getAllByRole('button', { name: 'Show more' });
    expect(more).toHaveLength(3);
    const [text] = more;
    expect(text).toHaveAttribute('aria-expanded', 'false');
    expect(plan.closest('p')).toHaveClass('line-clamp-6');
    if (text !== undefined) fireEvent.click(text);
    expect(plan.closest('p')).not.toHaveClass('line-clamp-6');
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  test('a long list and a long output show their first part until opened', () => {
    show(PLAN_STEP);
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    expect(screen.queryByText('src/audit/export/part-13.ts')).toBeNull();
    for (const button of screen.getAllByRole('button', { name: 'Show more' })) {
      fireEvent.click(button);
    }
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    expect(screen.getByText('src/audit/export/part-16.ts')).toBeInTheDocument();
  });

  test('short text shows whole with no button', () => {
    show(ROUND_1);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});
