import { describe, expect, test } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { Select } from '#ui/field/index';

const OPTIONS = [
  { value: 'viewer', label: 'Viewer', disabled: true },
  { value: 'admin', label: 'Admin' },
];

describe('Select', () => {
  test('names the trigger and shows the chosen label', () => {
    render(
      <Select
        label="Role for Ada Park"
        value="admin"
        options={OPTIONS}
        onValueChange={() => undefined}
      />,
    );
    expect(screen.getByRole('combobox', { name: 'Role for Ada Park' })).toHaveTextContent('Admin');
  });

  test('opens with disabled options and the note under them', async () => {
    render(
      <Select
        label="Role"
        value="admin"
        options={OPTIONS}
        defaultOpen
        note="You are the only Admin."
        onValueChange={() => undefined}
      />,
    );
    expect(await screen.findByRole('option', { name: 'Viewer' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByText('You are the only Admin.')).toBeInTheDocument();
  });
});
