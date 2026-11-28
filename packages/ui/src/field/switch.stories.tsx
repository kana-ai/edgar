import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { Switch, type SwitchProps } from './switch';

const meta = {
  title: 'Primitives/Switch',
  component: Switch,
  args: {
    'aria-label': 'Email reminders',
    defaultChecked: true,
    disabled: false,
    onCheckedChange: fn<NonNullable<SwitchProps['onCheckedChange']>>(),
  },
  argTypes: { disabled: { control: 'boolean' } },
} satisfies Meta<typeof Switch>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const toggle = within(canvasElement).getByRole('switch', { name: 'Email reminders' });
    await expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await expect(toggle).not.toBeChecked();
    await expect(args.onCheckedChange).toHaveBeenLastCalledWith(false, expect.anything());
  },
};

export const Off: Story = { args: { defaultChecked: false } };

export const Disabled: Story = {
  args: { disabled: true },
  globals: { colorScheme: 'dark' },
  play: async ({ args, canvasElement }) => {
    const toggle = within(canvasElement).getByRole('switch', { name: 'Email reminders' });
    await userEvent.click(toggle);
    await expect(args.onCheckedChange).not.toHaveBeenCalled();
  },
};
