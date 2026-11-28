import { expect, within } from 'storybook/test';
import { Catalog, type Meta, type StoryObj } from '#storybook/index';
import { type Metric, Metrics } from './metrics';

const LIVE: readonly Metric[] = [
  { label: 'Stage', value: '4 of 6', suffix: 'Review, round 2' },
  { label: 'Cost', value: '$4.05', suffix: 'of $12' },
  { label: 'Running for', value: '21m' },
  { label: 'Reviews', value: '2', suffix: '· 1 sent back' },
];

const FAILED: readonly Metric[] = [
  { label: 'Stage', value: '5 of 6 · failed', tone: 'bad' },
  { label: 'Cost', value: '$2.86', suffix: 'of $12' },
  { label: 'Took', value: '25m 30s' },
  { label: 'Checks', value: '1 failed', suffix: '· 14 passed', tone: 'bad' },
];

const BUDGET: readonly Metric[] = [
  { label: 'Stage', value: '4 of 6', suffix: 'Review, round 3' },
  { label: 'Cost', value: '$12.00', suffix: 'of $12', tone: 'bad' },
  { label: 'Running for', value: '38m' },
];

const meta = {
  title: 'Data display/Metrics',
  component: Metrics,
  args: { items: LIVE },
} satisfies Meta<typeof Metrics>;

export default meta;

type Story = StoryObj<typeof meta>;

/** The header of a live run. */
export const LiveRun: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('term')).toHaveLength(4);
    await expect(canvas.getByText('of $12')).toHaveClass('text-muted');
  },
};

/** A failed run marks the metric that explains it. */
export const FailedRun: Story = {
  args: { items: FAILED },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('5 of 6 · failed')).toHaveClass('text-bad');
  },
};

export const BudgetReached: Story = {
  args: { items: BUDGET },
};

export const AllStates: Story = {
  render: () => (
    <Catalog
      sections={[
        { title: 'Live run', content: <Metrics items={LIVE} className="w-full" /> },
        { title: 'Failed run', content: <Metrics items={FAILED} className="w-full" /> },
        {
          title: 'Budget reached',
          description: 'Fewer tiles share the row equally.',
          content: <Metrics items={BUDGET} className="w-full" />,
        },
      ]}
    />
  ),
};
