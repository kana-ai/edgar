import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { Switch } from '#ui/field/index';

describe('Switch', () => {
  test('turns off on click and reports the new state', () => {
    const seen: boolean[] = [];
    render(
      <Switch
        aria-label="Email reminders"
        defaultChecked
        onCheckedChange={(on) => {
          seen.push(on);
        }}
      />,
    );
    const toggle = screen.getByRole('switch', { name: 'Email reminders' });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(seen).toEqual([false]);
  });
});
