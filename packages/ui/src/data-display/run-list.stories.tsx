import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { RUNS } from './fixtures';
import { RunList, type RunListProps } from './run-list';

const meta = {
  title: 'Data display/Run list',
  component: RunList,
  args: { label: 'Runs', items: RUNS, onSelect: fn<RunListProps['onSelect']>() },
  argTypes: {
    items: { control: false },
    selectedKey: { control: 'select', options: [undefined, ...RUNS.map((run) => run.key)] },
  },
  render: function Render(args) {
    /* Local state, not useArgs: an args update re-renders the story and clears the fn() spy. */
    const [picked, setPicked] = useState<string>();
    return (
      <RunList
        {...args}
        selectedKey={picked ?? args.selectedKey}
        onSelect={(key) => {
          args.onSelect(key);
          setPicked(key);
        }}
      />
    );
  },
} satisfies Meta<typeof RunList>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Every run state, as the Home list shows them. Click a row to select it. */
export const Playground: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const row = canvas.getByRole('button', { name: /Add an audit log export/ });
    await userEvent.click(row);
    await expect(args.onSelect).toHaveBeenCalledWith('R-2492');
    await expect(row).toHaveAttribute('aria-current', 'true');
  },
};

/** The top of Home: the rows that need a person carry a chip. */
export const WaitingOnYou: Story = {
  args: {
    label: 'Waiting on you',
    items: RUNS.filter((run) => run.state === 'waiting' || run.state === 'failed'),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('list', { name: 'Waiting on you' })).toBeVisible();
    await expect(canvas.getByText('Question')).toBeVisible();
    await expect(canvas.getByText('Budget reached')).toBeVisible();
    await expect(canvas.getByText('$12.00')).toBeVisible();
  },
};

export const InFlight: Story = {
  args: {
    label: 'Running',
    items: RUNS.filter(
      (run) => run.state === 'running' || run.state === 'claimed' || run.state === 'pending',
    ),
  },
};

/** The selected row fills and the rules beside it give way. */
export const Selected: Story = {
  args: { selectedKey: 'R-2494' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('button', { name: /Paginate the webhooks endpoint/ }),
    ).toHaveAttribute('aria-current', 'true');
    await userEvent.click(canvas.getByRole('button', { name: /Fix the dark mode toggle flicker/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('R-2488');
    await expect(
      canvas.getByRole('button', { name: /Fix the dark mode toggle flicker/ }),
    ).toHaveAttribute('aria-current', 'true');
    await expect(
      canvas.getByRole('button', { name: /Paginate the webhooks endpoint/ }),
    ).not.toHaveAttribute('aria-current');
  },
};

export const KeyboardSelect: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.tab();
    await expect(
      within(canvasElement).getByRole('button', { name: /Move sessions to the new store/ }),
    ).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(args.onSelect).toHaveBeenCalledWith('R-2496');
  },
};
