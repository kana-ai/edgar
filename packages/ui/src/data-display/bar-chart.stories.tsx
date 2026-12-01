import { expect, fn, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { type Bar, BarChart } from './bar-chart';
import { formatCents } from './format';

const WEEK: readonly Bar[] = [
  { key: 'mon', label: 'Mon', value: 6410 },
  { key: 'tue', label: 'Tue', value: 7230 },
  { key: 'wed', label: 'Wed', value: 15120, note: 'Limit reached' },
  { key: 'thu', label: 'Thu', value: 1230 },
  { key: 'fri', label: 'Fri', value: 4120, estimate: 325 },
];

const meta = {
  title: 'Data display/Bar chart',
  component: BarChart,
  args: {
    caption: 'Spend per day, US dollars',
    bars: WEEK,
    max: 16000,
    ticks: [0, 4000, 8000, 12000, 16000],
    axis: WEEK.map((bar, index) => ({ index, label: bar.label })),
    format: formatCents,
    formatTick: (cents: number) => `$${cents / 100}`,
    limit: { value: 15000, label: 'Daily limit $150' },
  },
  decorators: [
    (Story) => (
      <div className="w-160 p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BarChart>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Read-only: the values reach screen readers through a hidden table. */
export const Spend: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('figure')).toBeVisible();
    const table = canvas.getByRole('table', { name: 'Spend per day, US dollars' });
    await expect(table.closest('.sr-only')?.getBoundingClientRect().height).toBeLessThanOrEqual(1);
    await expect(canvas.getByText('$41.20, $3.25 of it estimated')).toBeInTheDocument();
    await expect(canvas.queryByRole('button')).toBeNull();
  },
};

/** Each bar opens its own detail; the open one stays dark. */
export const Selectable: Story = {
  args: { selectedKey: 'wed', onSelect: fn<(key: string) => void>() },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('button', { name: /^Wed, \$151\.20, Limit reached/ }),
    ).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(canvas.getByRole('button', { name: /^Mon/ }));
    await expect(args.onSelect).toHaveBeenCalledWith('mon');
  },
};

/** No limit line and a shorter plot, as the hourly chart. */
export const WithoutLimit: Story = {
  args: { limit: undefined, height: 110 },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByText('Daily limit $150')).toBeNull();
  },
};

/** The day that hit the limit is the last one, on a narrow chart: its note and the limit's value stay apart. */
export const LimitAtTheEdge: Story = {
  args: {
    bars: [
      { key: 'mon', label: 'Mon', value: 6410 },
      { key: 'tue', label: 'Tue', value: 7230 },
      { key: 'wed', label: 'Wed', value: 4120 },
      { key: 'thu', label: 'Thu', value: 1230 },
      { key: 'fri', label: 'Fri', value: 15120, note: 'Limit reached' },
    ],
  },
  decorators: [
    (Story) => (
      <div className="w-90 p-4">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const note = canvas.getByText('Limit reached').getBoundingClientRect();
    const limit = canvas.getByText('Daily limit $150').getBoundingClientRect();
    const apart =
      note.right <= limit.left ||
      limit.right <= note.left ||
      note.bottom <= limit.top ||
      limit.bottom <= note.top;
    await expect(apart).toBe(true);
  },
};
