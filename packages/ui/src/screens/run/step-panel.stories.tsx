import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import type { Meta, StoryObj } from '#storybook/index';
import { ASKED_STEP, PLAN_STEP, ROUND_1, STEP_REQUESTS } from '#ui/screens/fixtures/index';
import { StepPanel, type StepPanelProps } from './step-panel';

const meta = {
  title: 'Screens/Run/Step panel',
  component: StepPanel,
  args: {
    open: true,
    step: { ...PLAN_STEP, requests: Array.from({ length: 20 }, () => STEP_REQUESTS).flat() },
    onClose: fn<StepPanelProps['onClose']>(),
    onCopy: fn<StepPanelProps['onCopy']>(),
    onAction: fn<StepPanelProps['onAction']>(),
  },
  decorators: [
    (Story) => (
      <div className="flex h-[640px] justify-end">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof StepPanel>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A plan that runs long opens on its Summary, each long part clamped behind Show more; its 60 requests wait in their own tab. */
export const LongPlan: Story = {
  name: 'Long plan, many requests',
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Step details' });
    const summary = within(panel).getByRole('tab', { name: 'Summary' });
    await waitFor(() => expect(summary).toBeVisible());
    await expect(summary).toHaveAttribute('aria-selected', 'true');
    await expect(within(panel).getAllByRole('listitem')).toHaveLength(6);
    const [more] = within(panel).getAllByRole('button', { name: 'Show more' });
    if (more === undefined) throw new Error('no Show more button');
    await userEvent.click(more);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(more).toHaveTextContent('Show less');
    await userEvent.click(within(panel).getByRole('tab', { name: 'Requests 60' }));
    const table = await within(panel).findByRole('table', { name: 'Model requests' });
    await expect(within(table).getByText('60 requests')).toBeVisible();
    await userEvent.click(within(panel).getByRole('button', { name: 'Next page' }));
    await expect(within(panel).getByText('11–20 of 60 requests')).toBeVisible();
  },
};

export const LongPlanDark: Story = {
  name: 'Long plan, many requests, dark',
  globals: { colorScheme: 'dark' },
};

/** A step that has not asked a model anything yet keeps its Requests tab, with the empty state. */
export const NoRequests: Story = {
  name: 'No requests yet',
  args: { step: { ...PLAN_STEP, requests: [] } },
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Step details' });
    await userEvent.click(within(panel).getByRole('tab', { name: 'Requests' }));
    await waitFor(() =>
      expect(within(panel).getByRole('heading', { name: 'No model requests' })).toBeVisible(),
    );
  },
};

/** Short notes show whole, with no Show more, and a step whose requests are not loaded has no tabs. */
export const Short: Story = {
  args: { step: ROUND_1 },
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Step details' });
    await expect(within(panel).queryByRole('tablist')).toBeNull();
    await expect(within(panel).queryByRole('button', { name: 'Show more' })).toBeNull();
  },
};

/** A step waiting on a person says what it asked, and its button opens the question. */
export const AskedAQuestion: Story = {
  name: 'Asked a question',
  args: { step: ASKED_STEP },
  play: async ({ args, canvasElement }) => {
    const panel = within(canvasElement).getByRole('complementary', { name: 'Step details' });
    await waitFor(() =>
      expect(within(panel).getByText('Should I try one more round, or stop?')).toBeVisible(),
    );
    await userEvent.click(within(panel).getByRole('button', { name: 'Answer the question' }));
    await expect(args.onAction).toHaveBeenCalledWith('answer');
  },
};
