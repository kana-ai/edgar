import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { InputGroup, type InputGroupProps } from './group';

const meta = {
  title: 'Primitives/InputGroup',
  component: InputGroup,
  args: {
    'aria-label': 'Daily budget, US dollars',
    start: '$',
    end: 'USD a day',
    defaultValue: '150',
    inputMode: 'decimal',
    invalid: false,
    onValueChange: fn<NonNullable<InputGroupProps['onValueChange']>>(),
  },
  argTypes: { invalid: { control: 'boolean' } },
} satisfies Meta<typeof InputGroup>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Currency: Story = {
  play: async ({ args, canvasElement }) => {
    const input = within(canvasElement).getByRole('textbox', { name: 'Daily budget, US dollars' });
    await userEvent.clear(input);
    await userEvent.type(input, '200');
    await expect(args.onValueChange).toHaveBeenLastCalledWith('200', expect.anything());
  },
};

export const Invalid: Story = {
  args: {
    'aria-label': 'Per-run budget, US dollars',
    end: 'USD a run',
    defaultValue: '400',
    invalid: true,
  },
  globals: { colorScheme: 'dark' },
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole('textbox', {
      name: 'Per-run budget, US dollars',
    });
    await expect(input).toHaveAttribute('aria-invalid', 'true');
  },
};
