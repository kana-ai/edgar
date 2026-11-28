import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { RadioList, type RadioListProps } from './radio-list';

/** Holds the chosen value, as a form would. */
const Stateful = (args: RadioListProps) => {
  const [value, setValue] = useState(args.value);
  return (
    <RadioList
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
  title: 'Primitives/RadioList',
  component: Stateful,
  args: {
    label: 'When the old key stops working',
    value: 'turns-finish',
    className: 'w-100',
    choices: [
      {
        value: 'turns-finish',
        label: 'When running turns finish',
        badge: 'Recommended',
        description: 'At most 10 minutes. 4 runs are using it now.',
      },
      {
        value: 'now',
        label: 'At once',
        description: 'Turns using it fail once and retry with the new key.',
      },
    ],
    onValueChange: fn<(value: string) => void>(),
  },
} satisfies Meta<typeof Stateful>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByText('At once'));
    await expect(args.onValueChange).toHaveBeenCalledTimes(1);
    await expect(args.onValueChange).toHaveBeenCalledWith('now');
    await expect(canvas.getByRole('radio', { name: /At once/ })).toBeChecked();
  },
};

export const Dark: Story = { globals: { colorScheme: 'dark' } };

export const Numbered: Story = {
  args: { numbered: true },
  play: async ({ canvasElement }) => {
    const keys = [...canvasElement.querySelectorAll('kbd')].map((key) => key.textContent);
    await expect(keys).toEqual(['1', '2']);
  },
};
