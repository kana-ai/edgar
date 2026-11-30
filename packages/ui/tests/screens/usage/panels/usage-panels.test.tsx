import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { USAGE, USAGE_NOV_25 } from '#ui/screens/fixtures/index';
import { DayPanel, HeldPanel, OverrunPanel } from '#ui/screens/usage/panels/usage-panels';
import type { CostLine } from '#ui/screens/usage/types';

const lines: readonly CostLine[] = Array.from({ length: 60 }, (_unused, i) => ({
  ticket: `API-${i}`,
  title: `Run ${i}`,
  state: 'parked',
  detail: 'Parked after Implement',
  cents: 100,
}));

const loaded = (value: readonly CostLine[]) => ({
  state: 'loaded' as const,
  result: { ok: true as const, value },
});

const day = {
  key: '2026-11-25',
  label: 'Nov 25',
  long: 'Wednesday, Nov 25',
  cents: 6000,
  estimateCents: 0,
};

describe('usage side panels', () => {
  test('more held runs than a page show one page and a pager that moves to the next', () => {
    render(<HeldPanel lines={lines} onClose={() => undefined} />);
    const panel = screen.getByRole('complementary', { name: 'Held by the daily limit' });
    expect(within(panel).getAllByRole('listitem')).toHaveLength(20);
    expect(within(panel).getByText('1–20 of 60 runs')).toBeInTheDocument();
    expect(
      within(panel).getByRole('navigation', { name: 'Pages of the panel’s runs' }),
    ).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Next page' }));
    expect(within(panel).getAllByRole('listitem')).toHaveLength(20);
    expect(within(panel).getByText('21–40 of 60 runs')).toBeInTheDocument();
    expect(within(panel).getByText('Run 20')).toBeInTheDocument();
  });

  test('more runs on a day than a page show one page, the day total of all, and a pager', () => {
    render(
      <DayPanel
        day={day}
        lines={loaded(lines)}
        onDay={() => undefined}
        onClose={() => undefined}
      />,
    );
    const panel = screen.getByRole('complementary', { name: 'Wednesday, Nov 25' });
    expect(within(panel).getAllByRole('listitem')).toHaveLength(20);
    expect(within(panel).getByText('60 runs')).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Next page' }));
    expect(within(panel).getByText('21–40 of 60 runs')).toBeInTheDocument();
  });

  test('a short list keeps the pager on its one page, and an empty one shows none', () => {
    render(
      <DayPanel
        day={day}
        lines={loaded(USAGE_NOV_25)}
        onDay={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(
      screen.getByText(`1–${USAGE_NOV_25.length} of ${USAGE_NOV_25.length} runs`),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    render(<HeldPanel lines={[]} onClose={() => undefined} />);
    const held = screen.getByRole('complementary', { name: 'Held by the daily limit' });
    expect(within(held).queryByRole('button', { name: 'Next page' })).toBeNull();
  });

  test('runs that are still loading show grey bars, not an empty day', () => {
    render(
      <DayPanel
        day={day}
        lines={{ state: 'loading' }}
        onDay={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByLabelText('Loading the day’s runs')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  test('runs that did not load say so, and Retry opens the same day', () => {
    const opened: string[] = [];
    render(
      <DayPanel
        day={day}
        lines={{ state: 'loaded', result: { ok: false, error: 'unavailable' } }}
        onDay={(key) => {
          opened.push(key);
        }}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Runs didn’t load' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(opened).toEqual(['2026-11-25']);
  });

  test('a run at its limit shows only the choices that have a handler', () => {
    const overrun = USAGE.overrun;
    if (overrun === undefined) throw new Error('the fixture has a run at its limit');
    const stopped: string[] = [];
    const { unmount } = render(
      <OverrunPanel
        overrun={overrun}
        canManage
        onClose={() => undefined}
        onStop={(ticket) => {
          stopped.push(ticket);
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop run' }));
    expect(stopped).toEqual(['API-35']);
    expect(screen.queryByRole('button', { name: overrun.addLabel })).toBeNull();
    unmount();
    render(<OverrunPanel overrun={overrun} canManage onClose={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Stop run' })).toBeNull();
    expect(screen.queryByRole('button', { name: overrun.addLabel })).toBeNull();
  });
});
