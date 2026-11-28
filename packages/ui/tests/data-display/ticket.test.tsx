import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { Ticket } from '#ui/data-display/index';

describe('Ticket', () => {
  test('a GitHub issue drops its owner and always keeps its number whole', () => {
    render(<Ticket id="acme/widget-service#6" />);
    const label = screen.getByTitle('acme/widget-service#6');
    expect([
      screen.getByText('widget-service').className.includes('truncate'),
      screen.getByText('#6').className.includes('shrink-0'),
    ]).toEqual([true, true]);
    expect(label.className.includes('whitespace-nowrap')).toBe(true);
  });

  test('a card id reads as it is, on one line', () => {
    render(<Ticket id="ABC-128" />);
    expect(screen.getByTitle('ABC-128').textContent).toBe('ABC-128');
  });
});
