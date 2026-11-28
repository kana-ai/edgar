import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { BudgetMeter } from '#ui/data-display/index';

describe('BudgetMeter', () => {
  test('reports the share spent as a meter and hatches the estimate at the end', () => {
    render(
      <BudgetMeter
        label="Today"
        value="$41.20"
        limit="of $150"
        spent={0.2747}
        estimate={0.0217}
        note="27%"
      />,
    );
    const meter = screen.getByRole('meter', { name: 'Today' });
    expect(meter.getAttribute('value')).toBe('27');
    expect(meter.getAttribute('aria-valuetext')).toBe('$41.20 of $150');
    expect(meter.parentElement?.querySelectorAll('i')).toHaveLength(2);
  });

  test('keeps an overspent bar full and colours the figure for a reached limit', () => {
    render(
      <BudgetMeter
        label="Today"
        value="$151.84"
        limit="of $150"
        spent={1.0123}
        tone="bad"
        note="over"
      />,
    );
    const fill = screen.getByRole('meter').nextElementSibling;
    expect(fill?.getAttribute('style')).toContain('width: 100%');
    expect(screen.getByText('$151.84').className).toContain('text-bad');
  });

  test('has no meter when only the limit is known', () => {
    render(<BudgetMeter label="Each run" value="$12" limit="a run" note="No run has reached it" />);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByText('No run has reached it')).toBeTruthy();
  });
});
