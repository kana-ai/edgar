import { expect, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { RunHistory } from './run-history';

const meta = {
  title: 'Data display/Run history',
  component: RunHistory,
  args: {
    runs: [
      {
        id: 'R-2492',
        state: 'running',
        title: 'Add an audit log export',
        costCents: 405,
        detail: 'Today 09:10 · Review, round 2',
      },
      {
        id: 'R-2471',
        state: 'failed',
        title: 'Add an audit log export',
        costCents: 286,
        detail: 'Mon 10:12 · failed at Checks',
      },
      {
        id: 'R-2463',
        state: 'cancelled',
        title: 'Add an audit log export',
        costCents: 61,
        detail: 'Fri 16:40 · stopped by Ada Park',
      },
    ],
  },
  decorators: [
    (Story) => (
      <div className="max-w-90">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RunHistory>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Every run of PLAT-409, newest first. */
export const Ticket: Story = {
  play: async ({ canvasElement }) => {
    const runs = within(
      within(canvasElement).getByRole('list', { name: 'Runs of this ticket' }),
    ).getAllByRole('listitem');
    await expect(runs).toHaveLength(3);
    await expect(runs[0]).toHaveTextContent('R-2492');
    await expect(runs[1]).toHaveTextContent('$2.86');
  },
};

export const Merged: Story = {
  args: {
    runs: [
      {
        id: 'R-2480',
        state: 'succeeded',
        title: 'Return 404 for archived projects',
        costCents: 198,
        detail: 'Tue 11:05 · pull request #318 merged',
      },
    ],
  },
};

export const WithoutCosts: Story = {
  name: 'Without costs, as a person who is no Admin sees them',
  args: {
    runs: [
      {
        id: 'R-2492',
        state: 'running',
        title: 'Add an audit log export',
        detail: 'Today 09:10 · Review, round 2',
        approximate: true,
      },
      {
        id: 'R-2471',
        state: 'failed',
        title: 'Add an audit log export',
        detail: 'Mon 10:12 · failed at Checks',
      },
    ],
  },
  play: async ({ canvasElement }) => {
    const list = within(canvasElement).getByRole('list', { name: 'Runs of this ticket' });
    await expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await expect(list).not.toHaveTextContent('$');
    await expect(list).not.toHaveTextContent('≈');
  },
};
