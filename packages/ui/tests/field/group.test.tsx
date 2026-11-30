import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { InputGroup } from '#ui/field/index';

describe('InputGroup', () => {
  test('shows its units around the value, hidden from assistive tech, and reports what is typed', () => {
    const typed: string[] = [];
    render(
      <InputGroup
        aria-label="Daily budget, US dollars"
        start="$"
        end="USD a day"
        defaultValue="150"
        onValueChange={(value: string) => {
          typed.push(value);
        }}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Daily budget, US dollars' });
    expect(input).toHaveValue('150');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(screen.getByText('$')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('USD a day')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.change(input, { target: { value: '200' } });
    expect(typed).toEqual(['200']);
  });

  test('an invalid value marks both the input and its box', () => {
    render(<InputGroup aria-label="Per-run budget, US dollars" end="USD a run" invalid />);
    const input = screen.getByRole('textbox', { name: 'Per-run budget, US dollars' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.parentElement).toHaveAttribute('data-invalid');
  });

  test('without units it is only the box and the input', () => {
    render(<InputGroup aria-label="Public address" />);
    const input = screen.getByRole('textbox', { name: 'Public address' });
    expect(input.parentElement?.children).toHaveLength(1);
  });
});
