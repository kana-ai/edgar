import { describe, expect, test } from 'bun:test';
import { render } from '@testing-library/react';
import { Cell, timeText } from '#ui/screens/document/cell';
import type { ScreenContext } from '#ui/screens/document/types';

const at = (year: number, month: number, day: number, hour: number, minute: number) =>
  new Date(year, month - 1, day, hour, minute).toISOString();

describe('timeText', () => {
  const now = new Date(2026, 11, 1, 18, 0);

  test('today and yesterday read as words with the clock', () => {
    expect(timeText(at(2026, 12, 1, 14, 20), now)).toBe('Today 14:20');
    expect(timeText(at(2026, 11, 30, 9, 5), now)).toBe('Yesterday 09:05');
  });

  test('an older day this year reads as its date, another year with its year', () => {
    expect(timeText(at(2026, 11, 28, 16, 5), now)).toBe('Nov 28 16:05');
    expect(timeText(at(2025, 3, 4, 8, 0), now)).toBe('Mar 4, 2025 08:00');
  });
});

describe('Cell', () => {
  const context: ScreenContext = {
    query: '',
    onNavigate: () => undefined,
    onCall: () => Promise.resolve({ ok: true }),
  };

  test('a text cell draws its tags beside it and its detail on a second line', () => {
    const { container } = render(
      <Cell
        cell={{
          kind: 'text',
          text: 'Move every payments caller to idempotency keys',
          detail: 'The old payments SDK call is removed.',
          tags: [{ text: 'Breaking', tone: 'bad' }],
        }}
        context={context}
      />,
    );
    expect(container.textContent).toBe(
      'Move every payments caller to idempotency keysBreakingThe old payments SDK call is removed.',
    );
    expect(container.querySelector('.bg-bad-soft')?.textContent).toBe('Breaking');
  });
});
