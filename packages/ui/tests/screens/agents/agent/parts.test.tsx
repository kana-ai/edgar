import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Rounds } from '#ui/screens/agents/agent/parts';
import type { Round } from '#ui/screens/agents/types';

const rounds: readonly Round[] = Array.from({ length: 25 }, (_unused, index) => ({
  key: `r-${index + 1}`,
  state: 'succeeded',
  ticket: `PLAT-${index + 1}`,
  title: `Round ${index + 1}`,
  costCents: 100,
  detail: 'Today 09:00',
}));

describe('Rounds', () => {
  test('pages its rounds 10 at a time with the same pager as every list', () => {
    render(<Rounds label="Recent rounds" rounds={rounds} onOpenRuns={() => undefined} />);
    const list = screen.getByRole('list', { name: 'Recent rounds' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    expect(screen.getByText('1–10 of 25 runs')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Page 3' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(within(list).getByText('Round 21')).toBeInTheDocument();
  });

  test('with no round there is no pager', () => {
    render(<Rounds label="Recent runs" rounds={[]} onOpenRuns={() => undefined} />);
    expect(screen.queryByRole('navigation', { name: 'Pages of Recent runs' })).toBeNull();
  });
});
