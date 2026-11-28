import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { UsageRange } from '#ui/screens/usage/usage-header';

describe('UsageRange', () => {
  test('names the window and its tally as text, with no control the usage route cannot back', () => {
    render(<UsageRange range="This month" meta="$12.40 · 3 runs" />);
    expect(screen.getByText('This month')).toBeInTheDocument();
    expect(screen.getByText('$12.40 · 3 runs')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});
