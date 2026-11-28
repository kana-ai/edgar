import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Select, type SelectProps } from './select';

const HOURS = [
  { value: 'early', label: 'Mon–Fri, 08:30–17:30' },
  { value: 'usual', label: 'Mon–Fri, 09:00–18:00' },
  { value: 'always', label: 'Every day, all day', disabled: true },
];

/** Holds the chosen value, as a form would. */
const Stateful = (args: SelectProps) => {
  const [value, setValue] = useState(args.value);
  return (
    <Select
      {...args}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        args.onValueChange(next);
      }}
    />
  );
};

const meta = {
  title: 'Primitives/Select',
  component: Stateful,
  args: {
    label: 'Working hours',
    value: 'usual',
    options: HOURS,
    onValueChange: fn<(value: string) => void>(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const trigger = within(canvasElement).getByRole('combobox', { name: 'Working hours' });
    await userEvent.click(trigger);
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByRole('option', { name: 'Every day, all day' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await userEvent.click(body.getByRole('option', { name: 'Mon–Fri, 08:30–17:30' }));
    await expect(args.onValueChange).toHaveBeenCalledWith('early');
    await expect(trigger).toHaveTextContent('Mon–Fri, 08:30–17:30');
    /* The axe check runs after play; wait until the closing list and its focus guards are gone. */
    await waitFor(() => expect(body.queryByRole('listbox')).toBeNull());
  },
};

export const SmallWithNote: Story = {
  name: 'Small, with a note',
  globals: { colorScheme: 'dark' },
  args: {
    label: 'Role for Ada Park',
    size: 'sm',
    value: 'admin',
    defaultOpen: true,
    options: [
      {
        value: 'viewer',
        label: 'Viewer',
        description: 'Sees every run, cost and setting',
        disabled: true,
      },
      { value: 'admin', label: 'Admin', description: 'Also changes settings and members' },
    ],
    note: 'You are the only Admin. Make someone else an Admin first.',
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByText(/You are the only Admin/)).toBeVisible();
  },
};
