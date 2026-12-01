import { describe, expect, mock, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { type Bar, BarChart, describeValue, formatCents } from '#ui/data-display/index';

const BARS: readonly Bar[] = [
  { key: 'mon', label: 'Mon', value: 6410 },
  { key: 'tue', label: 'Tue', value: 15120, note: 'Limit reached' },
  { key: 'wed', label: 'Wed', value: 4120, estimate: 325 },
];

const chart = (extra: Partial<Parameters<typeof BarChart>[0]> = {}) =>
  render(
    <BarChart
      caption="Spend per day, US dollars"
      bars={BARS}
      max={16000}
      ticks={[0, 8000, 16000]}
      axis={[{ index: 0, label: 'Mon' }]}
      format={formatCents}
      formatTick={(cents) => `$${cents / 100}`}
      {...extra}
    />,
  );

describe('describeValue', () => {
  test('says how much of a bar is still an estimate', () => {
    expect(describeValue({ key: 'a', label: 'A', value: 4120, estimate: 325 }, formatCents)).toBe(
      '$41.20, $3.25 of it estimated',
    );
    expect(describeValue({ key: 'a', label: 'A', value: 6410 }, formatCents)).toBe('$64.10');
  });
});

describe('BarChart', () => {
  test('gives screen readers a table of every bar when bars are not buttons', () => {
    chart();
    const table = screen.getByRole('table', { name: 'Spend per day, US dollars' });
    expect(table.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  test('makes each bar a button named with its label, value and note, and reports the pick', () => {
    const onSelect = mock((_key: string) => undefined);
    chart({ onSelect, selectedKey: 'tue' });
    const tue = screen.getByRole('button', { name: 'Tue, $151.20, Limit reached' });
    expect(tue.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Mon, $64.10' }));
    expect(onSelect).toHaveBeenCalledWith('mon');
  });

  test('keeps the columns given for periods still to come, and places axis labels by them', () => {
    const { container } = chart({ slots: 6, axis: [{ index: 2, label: 'Wed' }] });
    const plot = container.querySelector('.flex.items-end');
    const label = container.querySelector<HTMLElement>('span[style*="left"]');
    expect([plot?.children.length, label?.textContent, label?.style.left]).toEqual([
      6,
      'Wed',
      `${(2.5 / 6) * 100}%`,
    ]);
  });

  test('names the limit with its value in the legend only when a limit is given', () => {
    chart();
    expect(screen.queryByText('Daily limit $150')).toBeNull();
    chart({ limit: { value: 15000, label: 'Daily limit $150' } });
    expect(screen.getByText('Daily limit $150')).toBeTruthy();
  });

  test('names today and the estimate in the legend only when a bar has them', () => {
    const shown = () => [
      screen.queryByText('Today') !== null,
      screen.queryByText('Estimate, still running') !== null,
    ];
    const { unmount } = chart({ bars: [{ key: 'mon', label: 'Mon', value: 6410, today: true }] });
    const today = shown();
    unmount();
    chart();
    expect([today, shown()]).toEqual([
      [true, false],
      [false, true],
    ]);
  });
});
