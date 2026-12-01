import { expect, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { STEP_REQUESTS } from '#ui/screens/fixtures/index';
import { StepRequests } from './step-requests';

const meta = {
  title: 'Screens/Run/Step requests',
  component: StepRequests,
  args: { requests: STEP_REQUESTS },
  decorators: [
    (Story) => (
      <div className="w-84">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof StepRequests>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A review step's requests: whose key paid each, one cut short, and the total. */
export const Typical: Story = {
  play: async ({ canvasElement }) => {
    const table = within(canvasElement).getByRole('table', { name: 'Model requests' });
    await expect(within(table).getByText('Shared · grace')).toBeVisible();
    await expect(within(table).getByText('3 requests')).toBeVisible();
  },
};

/** A long step: more requests than a page, the total over all of them, and the pager under the table. */
export const ManyRequests: Story = {
  name: 'Many requests',
  args: { requests: Array.from({ length: 20 }, () => STEP_REQUESTS).flat() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const table = canvas.getByRole('table', { name: 'Model requests' });
    await expect(within(table).getAllByRole('row')).toHaveLength(12);
    await expect(within(table).getByText('60 requests')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Next page' }));
    await expect(canvas.getByText('11–20 of 60 requests')).toBeVisible();
  },
};

export const TypicalDark: Story = {
  name: 'Typical, dark',
  globals: { colorScheme: 'dark' },
};

/** A step that has not asked a model anything yet. */
export const Empty: Story = {
  args: { requests: [] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'No model requests' })).toBeVisible();
    await expect(
      canvas.getByRole('img', { name: 'A sieve with nothing caught in it' }),
    ).toBeVisible();
  },
};

export const EmptyDark: Story = {
  name: 'Empty, dark',
  globals: { colorScheme: 'dark' },
  args: { requests: [] },
};
