import { expect, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { BudgetMeter } from './budget-meter';

const meta = {
  title: 'Data display/Budget meter',
  component: BudgetMeter,
  args: {
    label: 'Today',
    value: '$41.20',
    limit: 'of $150',
    spent: 4120 / 15000,
    estimate: 325 / 15000,
    note: '27% · $3.25 of it estimated',
  },
  decorators: [
    (Story) => (
      <div className="w-90 p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BudgetMeter>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Spend with its still-running part hatched at the end. */
export const Normal: Story = {
  play: async ({ canvasElement }) => {
    const meter = within(canvasElement).getByRole('meter', { name: /Today/ });
    await expect(meter).toHaveAttribute('value', '27');
    await expect(meter).toHaveAttribute('aria-valuetext', '$41.20 of $150');
  },
};

/** Past 80% of the limit the bar turns to the waiting colour. */
export const NearTheLimit: Story = {
  args: {
    value: '$138.40',
    spent: 13840 / 15000,
    estimate: 410 / 15000,
    tone: 'warn',
    note: '92% · $4.10 of it estimated',
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('meter')).toHaveAttribute('value', '92');
  },
};

/** Over the limit: the figure turns red and the bar stays full. */
export const Reached: Story = {
  args: {
    value: '$151.84',
    spent: 15184 / 15000,
    estimate: 0,
    tone: 'bad',
    note: '$1.84 over: working stages finished',
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('$151.84')).toHaveClass('text-bad');
  },
};

/** A limit with no bar, as each run's limit. */
export const LimitOnly: Story = {
  args: {
    label: 'Each run',
    value: '$12',
    limit: 'a run',
    spent: undefined,
    estimate: undefined,
    note: 'No run has reached it',
  },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByRole('meter')).toBeNull();
  },
};
