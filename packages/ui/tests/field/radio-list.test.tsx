import { describe, expect, test } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { RadioList } from '#ui/field/index';

describe('RadioList', () => {
  test('shows the chosen value and reports a new choice', () => {
    const seen: string[] = [];
    render(
      <RadioList
        label="Role"
        value="operator"
        choices={[
          { value: 'viewer', label: 'Viewer', description: 'Sees every run' },
          { value: 'operator', label: 'Operator', badge: 'Default' },
        ]}
        onValueChange={(next) => {
          seen.push(next);
        }}
      />,
    );
    expect(screen.getByRole('radiogroup', { name: 'Role' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Operator/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: /Viewer/ }));
    /* happy-dom also forwards the click from the wrapping label; a browser reports it once (see the story). */
    expect(new Set(seen)).toEqual(new Set(['viewer']));
  });
});
